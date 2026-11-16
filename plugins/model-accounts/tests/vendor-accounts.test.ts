import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { CredentialStore, MutableModels } from "@earendil-works/pi-ai";
import type { VendorLoginEvent } from "@yomni/contracts";
import { AccountStore } from "../src/account-store";
import { AccountService } from "../src/account-service";

it("reads stored profiles without preparing provider SDKs", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-vendor-startup-"));
  try {
    const store = new AccountStore(join(root, "accounts.json"), {
      encrypt: async (value) => value,
      decrypt: async (value) => value,
    });
    const service = new AccountService(
      store,
      () => {},
      async () => {},
      () => {
        throw new Error("Provider SDK must remain unloaded");
      },
    );
    expect(await service.profiles()).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("keeps two vendor accounts isolated and streams through the Yomni model adapter", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-vendor-"));
  try {
    const path = join(root, "accounts.json");
    const store = new AccountStore(path, {
      encrypt: async (value) => Buffer.from(value).toString("base64"),
      decrypt: async (value) => Buffer.from(value, "base64").toString(),
    });
    const events: VendorLoginEvent[] = [];
    const model = {
      id: "fixture-model",
      name: "Fixture",
      api: "openai-responses",
      provider: "fixture",
      baseUrl: "https://fixture.invalid",
      reasoning: true,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 100000,
      maxTokens: 10000,
    };
    const createModels = (credentials: CredentialStore) =>
      ({
        getProviders: () => [
          {
            id: "fixture",
            name: "Fixture",
            auth: { oauth: { name: "Fixture Account", loginLabel: "Sign in" } },
          },
        ],
        getProvider: (id: string) =>
          id === "fixture"
            ? {
                id,
                name: "Fixture",
                auth: { oauth: { name: "Fixture Account" } },
              }
            : undefined,
        getModel: (_vendor: string, id: string) =>
          id === model.id ? model : undefined,
        getAvailable: async () => [model],
        refresh: async () => ({ errors: new Map(), aborted: false }),
        login: async (
          vendor: string,
          _type: string,
          interaction: {
            prompt(input: { type: "text"; message: string }): Promise<string>;
          },
        ) => {
          const answer = await interaction.prompt({
            type: "text",
            message: "Account name",
          });
          return credentials.modify(vendor, async () => ({
            type: "oauth",
            access: answer,
            refresh: answer,
            expires: Date.now() + 3600000,
          }));
        },
        streamSimple: () => ({
          async *[Symbol.asyncIterator]() {
            yield { type: "thinking_delta", delta: "inspect" };
            yield {
              type: "toolcall_end",
              toolCall: {
                id: "call-1",
                name: "yomni.fs.read",
                arguments: { path: "a.txt" },
              },
            };
            yield { type: "text_delta", delta: "from account" };
            yield {
              type: "done",
              reason: "stop",
              message: {
                ...model,
                content: [
                  {
                    type: "toolCall",
                    id: "call-1",
                    name: "yomni.fs.read",
                    arguments: { path: "a.txt" },
                  },
                ],
                usage: { input: 2, output: 3, cacheRead: 0, cacheWrite: 0 },
              },
            };
          },
        }),
      }) as unknown as MutableModels;
    const service = new AccountService(
      store,
      (event) => events.push(event),
      async () => {},
      createModels,
    );
    async function connect(name: string) {
      const { loginId } = await service.start("fixture", "test.caller");
      await new Promise((resolve) => setTimeout(resolve, 0));
      const prompt = events.find(
        (event) => event.loginId === loginId && event.type === "prompt",
      );
      if (!prompt || prompt.type !== "prompt")
        throw new Error("prompt missing");
      service.respond(loginId, prompt.promptId, name, "test.caller");
      for (
        let attempt = 0;
        attempt < 100 &&
        !events.some(
          (event) =>
            event.loginId === loginId &&
            ["done", "error", "cancelled"].includes(event.type),
        );
        attempt++
      )
        await new Promise((resolve) => setTimeout(resolve, 10));
      const done = events.find(
        (event) => event.loginId === loginId && event.type === "done",
      );
      if (!done || done.type !== "done")
        throw new Error(
          `login missing: ${JSON.stringify(events.filter((event) => event.loginId === loginId))}`,
        );
      return done.accountId;
    }
    const first = await connect("first-secret");
    const second = await connect("second-secret");
    expect(first).not.toBe(second);
    expect((await store.credential(first))?.type).toBe("oauth");
    expect((await store.credential(second))?.type).toBe("oauth");
    const stored = await (
      await import("node:fs/promises")
    ).readFile(path, "utf8");
    expect(stored).not.toContain("first-secret");
    expect(stored).not.toContain("second-secret");
    expect(
      (await service.profiles()).map((profile) => profile.connection?.kind),
    ).toEqual(["account", "account"]);
    const reopened = new AccountService(
      new AccountStore(path, {
        encrypt: async (value) => Buffer.from(value).toString("base64"),
        decrypt: async (value) => Buffer.from(value, "base64").toString(),
      }),
      () => {},
      async () => {},
      createModels,
    );
    expect((await reopened.profiles()).map((profile) => profile.id)).toEqual([
      first,
      second,
    ]);
    const adapter = await reopened.adapter(first, "fixture-model", "none");
    const output = [];
    for await (const event of adapter.stream({
      sessionId: "session",
      runId: "run",
      messages: [{ id: "1", role: "user", content: "hello", createdAt: "" }],
      tools: [],
      signal: new AbortController().signal,
    } as never))
      output.push(event);
    expect(
      output.filter((event) => event.type !== "model-blocks"),
    ).toMatchObject([
      { type: "thinking-delta", text: "inspect" },
      { type: "text-delta", text: "from account" },
      {
        type: "tool-call",
        id: "call-1",
        name: "yomni.fs.read",
        input: { path: "a.txt" },
      },
      { type: "completed" },
    ]);
    await service.remove(first);
    expect((await store.list()).map((account) => account.id)).toEqual([second]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
