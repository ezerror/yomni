import { mkdtemp, rm } from "node:fs/promises";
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
