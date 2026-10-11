import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { CredentialStore, MutableModels } from "@earendil-works/pi-ai";
import type { CatalogModel, ModelCatalogSnapshot } from "@modera/contracts";
import { AccountStore } from "../apps/desktop/src/main/vendor-accounts/account-store";
import { AccountService } from "../apps/desktop/src/main/vendor-accounts/account-service";
import {
  accountCatalogEntry,
  catalogProviderFor,
} from "../apps/desktop/src/main/vendor-accounts/vendor-account-catalog";
import type { ModelCatalogService } from "../apps/desktop/src/main/services/model-catalog-service";

const catalogEntry: CatalogModel = {
  providerId: "openai",
  providerName: "OpenAI",
  id: "gpt-6.1-sol",
  name: "GPT-6.1 Sol",
  contextWindow: 1_050_000,
  maxOutputTokens: 128_000,
  input: ["text", "image", "pdf"],
  output: ["text"],
  reasoning: true,
  tools: true,
};

const accountModel = (id: string, name: string, contextWindow: number) => ({
  id,
  name,
  api: "openai-codex-responses",
  provider: "openai-codex",
  baseUrl: "https://chatgpt.com/backend-api",
  reasoning: true,
  input: ["text"] as const,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow,
  maxTokens: 32_000,
});

const catalogSnapshot: ModelCatalogSnapshot = {
  source: "test",
  updatedAt: new Date().toISOString(),
  models: [catalogEntry],
};
const catalogService = {
  list: async () => catalogSnapshot,
} as unknown as ModelCatalogService;

it("maps a sign-in vendor onto the models.dev provider that publishes it", () => {
  expect(catalogProviderFor("openai-codex")).toBe("openai");
  expect(catalogProviderFor("openai")).toBe("openai");
  // A gateway models.dev does not publish keeps its own key instead of guessing.
  expect(catalogProviderFor("radius")).toBe("radius");
  expect(
    accountCatalogEntry([catalogEntry], "openai-codex", "gpt-6.1-sol"),
  ).toBe(catalogEntry);
  expect(
    accountCatalogEntry([catalogEntry], "openai-codex", "gpt-5.3-codex-spark"),
  ).toBeUndefined();
});

it("opens a signed-in account with every served model selected and catalog facts applied", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-vendor-catalog-"));
  try {
    const path = join(root, "accounts.json");
    const store = new AccountStore(path, {
      encrypt: (value) => Buffer.from(value).toString("base64"),
      decrypt: (value) => Buffer.from(value, "base64").toString(),
    });
    // pi-ai's generated baseline lags models.dev, so the two disagree on purpose.
    const newest = accountModel("gpt-6.1-sol", "GPT-6.1 Sol", 272_000);
    const older = accountModel(
      "gpt-5.3-codex-spark",
      "GPT-5.3 Codex Spark",
      128_000,
    );
    const createModels = (credentials: CredentialStore) =>
      ({
        getProviders: () => [
          {
            id: "openai-codex",
            name: "OpenAI Codex",
            auth: { oauth: { name: "OpenAI (ChatGPT Plus/Pro)" } },
          },
        ],
        getProvider: (id: string) =>
          id === "openai-codex"
            ? {
                id,
                name: "OpenAI Codex",
                auth: { oauth: { name: "OpenAI (ChatGPT Plus/Pro)" } },
              }
            : undefined,
        getModel: (_vendor: string, id: string) =>
          [newest, older].find((model) => model.id === id),
        getAvailable: async () => [newest, older],
        refresh: async () => ({ errors: new Map(), aborted: false }),
        login: async (vendor: string) =>
          credentials.modify(vendor, async () => ({
            type: "oauth" as const,
            access: "access",
            refresh: "refresh",
            expires: Date.now() + 3_600_000,
          })),
      }) as unknown as MutableModels;
    const service = new AccountService(
      store,
      () => {},
      async () => {},
      createModels,
      catalogService,
    );
    const { loginId } = await service.start("openai-codex");
    for (let attempt = 0; attempt < 100; attempt++) {
      const account = (await store.list())[0];
      if (account && account.models.length > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const account = (await store.list())[0];
    expect(account?.id).toBeTypeOf("string");
    expect(account?.selectedModelIds).toEqual([
      "gpt-6.1-sol",
      "gpt-5.3-codex-spark",
    ]);
    expect(account?.models.map((model) => model.id)).toEqual([
      "gpt-6.1-sol",
      "gpt-5.3-codex-spark",
    ]);
    const profiles = await service.profiles();
    const profile = profiles.find((candidate) => candidate.id === account?.id);
    expect(profile?.availableModels).toEqual([
      "gpt-6.1-sol",
      "gpt-5.3-codex-spark",
    ]);
    // models.dev owns the facts; an entry it does not publish keeps the baseline.
    expect(profile?.modelBudgets?.["gpt-6.1-sol"]).toEqual({
      contextWindowTokens: 1_050_000,
      maxOutputTokens: 128_000,
    });
    expect(profile?.modelBudgets?.["gpt-5.3-codex-spark"]).toEqual({
      contextWindowTokens: 128_000,
      maxOutputTokens: 32_000,
    });
    expect(loginId).toBeTypeOf("string");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
