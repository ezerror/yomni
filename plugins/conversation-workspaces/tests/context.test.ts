import { afterEach, expect, it, vi } from "vitest";
import type { PluginContext, ServiceCallContext } from "@yomni/contracts/plugin";
import { activate } from "../src/index";

const sessionId = "2bf32878-3542-4ab2-b108-1e39d103addc";
const dispose: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const fn of dispose.splice(0).reverse()) await fn();
});

async function fixture() {
  const query = vi.fn();
  const signal = new AbortController().signal;
  const module = await activate({
    signal,
    lifetime: { defer: (fn: () => void) => dispose.push(fn) },
    catalog: { list: () => [], changes: async function* () {} },
    services: { workflowQuery: { call: query }, workflowWrite: {}, resources: {} },
  } as unknown as PluginContext);
  const request = module!.services!["yomni.app-workspaces.bindings"]!.methods.context!;
  return {
    query,
    context: () => request.call({ sessionId }, { signal } as ServiceCallContext),
  };
}

it("classifies deleted conversations for pending views and resolves the next request afresh", async () => {
  const { query, context } = await fixture();
  query.mockResolvedValueOnce(null).mockResolvedValueOnce({});
  const results = await Promise.allSettled([context(), context()]);
  expect(query).toHaveBeenCalledOnce();
  for (const result of results) expect(result).toMatchObject({
    status: "rejected", reason: { code: "NOT_FOUND", source: "conversation-workspace", retryable: false },
  });
  await expect(context()).resolves.toMatchObject({ sessionId, source: "session" });
  expect(query).toHaveBeenCalledTimes(2);
});

it("does not label a storage failure as conversation removal", async () => {
  const { query, context } = await fixture();
  const error = Object.assign(new Error("storage"), { code: "EIO" });
  query.mockRejectedValueOnce(error);
  await expect(context()).rejects.toBe(error);
});
