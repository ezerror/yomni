import { expect, it } from "vitest";
import { ToolResultStore } from "../packages/agent-host/src/tool-result-store";
import { ToolExecutor, ToolRegistry } from "@modera/agent-host";
const context = {
  sessionId: "s",
  projectId: "p",
  runId: "r",
  signal: new AbortController().signal,
};

it("scopes references and respects revocation with bounded paging", () => {
  const store = new ToolResultStore();
  let allowed = true;
  const ref = store.put("x".repeat(5000), context, () => allowed)!;
  expect(store.read({ resultRef: ref }, context)).toMatchObject({
    hasMore: true,
    nextOffset: 3000,
  });
  expect(() =>
    store.read({ resultRef: ref }, { ...context, sessionId: "other" }),
  ).toThrow("UNAVAILABLE");
  expect(() =>
    store.read({ resultRef: ref }, { ...context, projectId: "other" }),
  ).toThrow("UNAVAILABLE");
  expect(() => store.read({ resultRef: ref, length: 4000 }, context)).toThrow(
    "INVALID",
  );
  allowed = false;
  expect(store.has(context)).toBe(false);
  expect(() => store.read({ resultRef: ref }, context)).toThrow("UNAVAILABLE");
});

it("evicts by capacity and expires references", () => {
  const store = new ToolResultStore(10);
  const first = store.put("123456", context, () => true)!;
  store.put("abcdef", context, () => true);
  expect(() => store.read({ resultRef: first }, context)).toThrow(
    "UNAVAILABLE",
  );
  expect(store.put("x".repeat(11), context, () => true)).toBeUndefined();
  const expired = new ToolResultStore(10, 0);
  const ref = expired.put("a", context, () => true)!;
  expect(() => expired.read({ resultRef: ref }, context)).toThrow(
    "UNAVAILABLE",
  );
});

it("retrieves full oversized results without rerunning the source and stops on disable", async () => {
  const registry = new ToolRegistry();
  let calls = 0;
  const data = { content: "test".repeat(8000), end: "final" };
  registry.register("source", {
    definition: {
      id: "large",
      title: "large",
      description: "",
      inputSchema: {},
      requiredPermissions: [],
    },
    execute: async () => {
      calls++;
      return data;
    },
  });
  const executor = new ToolExecutor(registry, async () => true);
  const result = JSON.parse(
    await executor.execute({ id: "call", name: "large", input: {} }, context),
  );
  expect(result.resultRef).toBeDefined();
  let offset = 0,
    text = "";
  do {
    const page = JSON.parse(
      await executor.execute(
        {
          id: `page${offset}`,
          name: "tool_result_read",
          input: { resultRef: result.resultRef, offset },
        },
        context,
      ),
    );
    text += page.content;
    offset = page.nextOffset;
    if (!page.hasMore) break;
  } while (offset < 100_000);
  expect(JSON.parse(text)).toEqual(data);
  expect(calls).toBe(1);
  registry.setEnabled("source", false, true);
  expect(
    JSON.parse(
      await executor.execute(
        {
          id: "blocked",
          name: "tool_result_read",
          input: { resultRef: result.resultRef },
        },
        context,
      ),
    ).error,
  ).toBe("RESULT_REFERENCE_UNAVAILABLE");
});
