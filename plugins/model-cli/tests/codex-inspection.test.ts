import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { CodexAdapter } from "../src/adapters/codex-adapter";
import { RpcRequestError, type AgentRpc } from "../src/transport/stdio-rpc";

it.each([
  ["chatgpt", "failed to fetch codex rate limits: code: token_revoked", true],
  ["chatgpt", "GET https://chatgpt.com/backend-api/wham/usage failed: 401 Unauthorized", true],
  ["chatgpt", "Encountered invalidated oauth token for user, failing request", true],
  ["chatgptAuthTokens", "refresh token has expired", true],
  ["chatgpt", "failed to fetch codex rate limits: error sending request for url", false],
  ["chatgpt", "upstream 429 Too Many Requests", false],
  ["chatgpt", "GET https://proxy.invalid/usage failed: 401 Unauthorized", false],
  ["apiKey", "ChatGPT authentication required to read rate limits", false],
  ["apiKey", "code: token_revoked", false],
] as const)("classifies %s quota failure %s without leaking the provider response", async (type, detail, stale) => {
  const root = await mkdtemp(join(tmpdir(), "yomni-quota-"));
  const close = vi.fn();
  const rpc: AgentRpc = {
    async request<T>(method: string) {
      if (method === "account/read") return { account: { type } } as T;
      if (method === "model/list") return { data: [{ model: "example" }] } as T;
      if (method === "config/read") return {} as T;
      if (method === "account/rateLimits/read") throw new RpcRequestError(method, -32603, detail);
      throw new Error("Unexpected " + method);
    },
    close, notify() {}, reply() {}, reject() {}, subscribe: () => () => {},
  };
  try {
    const adapter = new CodexAdapter(root, async () => {}, async () => rpc);
    const result = await adapter.inspect({ id: "fixture", name: "test", adapterId: "codex",
      authentication: "isolated-cli", executable: "codex", models: [], enabled: true, updatedAt: "" });
    expect(result.status?.state).toBe(stale ? "signed-out" : "unavailable");
    expect(result.account.state).toBe(stale ? "sign-in-required" : "connected");
    expect(result.resetOffer).toBeUndefined();
    expect(result.models[0]?.id).toBe("example");
    expect(JSON.stringify(result)).not.toContain(detail);
    expect(close).toHaveBeenCalledOnce();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each([
  ["unavailable", { usageMetadata: { failureKind: "usage-unavailable" } }, "code: token_revoked", false],
  ["stale", { usageMetadata: { failureKind: "stale-token" } }, "quota unavailable", true],
  ["foreign", { provider: "claude", usageMetadata: { failureKind: "stale-token" } }, "code: token_revoked", false],
  ["owner", { usageMetadata: { unverifiableOwner: true, failureKind: "stale-token" } }, "code: token_revoked", false],
  ["flat", { failureKind: "usage-unavailable" }, "code: token_revoked", false],
  ["unknown", { failureKind: "future-kind" }, "code: token_revoked", false],
  ["transport", {}, "failed to fetch codex rate limits: error sending request for url", false],
  ["fallback", {}, "access token could not be refreshed", true],
  ["api-key", { usageMetadata: { failureKind: "stale-token" } }, "code: token_revoked", false],
] as const)("resolves structured Codex usage failures before matching text (%s)", async (scenario, data, message, stale) => {
  const root = await mkdtemp(join(tmpdir(), "yomni-usage-wire-"));
  const executable = join(root, "quota.cjs");
  const type = scenario === "api-key" ? "apiKey" : "chatgpt";
  try {
    await writeFile(executable, `
      const replies = {
        "account/read": { account: { type: ${JSON.stringify(type)} } },
        "model/list": { data: [{ model: "fixture" }] },
      };
      require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
        const { id, method } = JSON.parse(line);
        if (id === undefined) return;
        const response = method === "account/rateLimits/read"
          ? { id, error: ${JSON.stringify({ code: -32603, message, data: { ...data, private: "never-export-this" } })} }
          : { id, result: replies[method] || {} };
        console.log(JSON.stringify(response));
      });
    `);
    const result = await new CodexAdapter(root, async () => {}).inspect({
      id: "fixture", name: "Quota", adapterId: "codex", authentication: "isolated-cli",
      executable, models: [], enabled: true, updatedAt: "",
    });
    expect(result.account.state).toBe(stale ? "sign-in-required" : "connected");
    expect(result.status?.state).toBe(stale ? "signed-out" : "unavailable");
    expect(result.models.map(m => m.id)).toEqual(["fixture"]);
    expect(JSON.stringify(result)).not.toMatch(/never-export-this|token_revoked|stale-token|usage-unavailable/);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

it("reads the catalog concurrently and classifies a quota rejection arriving before account metadata", async () => {
  let account!: (value: unknown) => void;
  const pending = new Promise(resolve => { account = resolve; });
  const requested: string[] = [];
  const close = vi.fn();
  const rpc: AgentRpc = {
    async request<T>(method: string) {
      requested.push(method);
      if (method === "account/read") return (await pending) as T;
      if (method === "account/rateLimits/read") throw new RpcRequestError(method, -32603, "token_revoked");
      if (method === "config/read") return { config: { model_reasoning_effort: "high" } } as T;
      if (method === "model/list") return { data: [{ model: "example", defaultReasoningEffort: "low",
        supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }] }] } as T;
      throw new Error("Unexpected " + method);
    },
    close, notify() {}, reply() {}, reject() {}, subscribe: () => () => {},
  };
  const adapter = new CodexAdapter(tmpdir(), async () => {}, async () => rpc);
  const inspection = adapter.inspect({ id: "fixture", name: "test", adapterId: "codex",
    authentication: "isolated-cli", executable: "codex", models: [], enabled: true, updatedAt: "" });
  try {
    await vi.waitFor(() => {
      expect(requested).toContain("model/list");
      expect(requested).toContain("account/rateLimits/read");
    });
    expect(close).not.toHaveBeenCalled();
  } finally {
    account({ account: { type: "chatgpt" } });
  }
  const result = await inspection;
  expect(result.account.state).toBe("sign-in-required");
  expect(result.models[0]?.reasoningOptions?.find(option => option.isDefault)?.id).toBe("high");
  expect(close).toHaveBeenCalledOnce();
});
