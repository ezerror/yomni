import { it, expect, vi } from "vitest";
import { ToolExecutor } from "@anypal/tool-runtime";
import { ToolRegistry } from "@anypal/tool-runtime";

it("kernel binds active calls only after approval and respects the trusted long-running budget", async () => {
  const registry = new ToolRegistry();
  const timeout = vi.spyOn(AbortSignal, "timeout");
  const controller = new AbortController();
  let entered = false;
  registry.register("example", {
    definition: {
      id: "interactive",
      title: "Interactive",
      description: "test",
      inputSchema: { type: "object" },
      requiredPermissions: [],
    },
    prepare: async () => ({
      input: {},
      preview: {},
      executionTimeoutMs: 90000,
    }),
    execute: async (_input, context) => {
      expect(context.toolCallId).toBe("call");
      entered = true;
      return new Promise((_resolve, reject) =>
        context.signal.addEventListener(
          "abort",
          () => reject(context.signal.reason),
          { once: true },
        ),
      );
    },
  });
  const executor = new ToolExecutor(registry, async () => {
    expect(executor.activeCall("s", "call")).toBeUndefined();
    return true;
  });
  const call = { id: "call", name: "interactive", input: {} };
  const pending = executor.execute(call, {
    sessionId: "s",
    runId: "r",
    signal: controller.signal,
  });
  try {
    await vi.waitFor(() => expect(entered).toBe(true));
    expect(timeout).toHaveBeenCalledWith(90000);
    expect(executor.activeCall("s", "call")).toEqual(call);
    expect(executor.activeCall("other", "call")).toBeUndefined();
    controller.abort(new Error("user cancelled"));
    expect(JSON.parse(await pending).error).toBe("user cancelled");
    expect(executor.activeCall("s", "call")).toBeUndefined();
  } finally {
    controller.abort();
    await pending;
    timeout.mockRestore();
  }
});

it("keeps streamed presentation data scoped to its tool call and clears it on reset", async () => {
  const registry = new ToolRegistry();
  registry.register("example", {
    definition: {
      id: "graph_preview",
      title: "Graph",
      description: "test",
      inputSchema: { type: "object" },
      requiredPermissions: [],
    },
    observeInputDelta: (delta) => ({ data: { fragment: delta } }),
    execute: async () => ({}),
  });
  const executor = new ToolExecutor(registry, async () => true);
  const context = {
    sessionId: "s",
    runId: "r",
    signal: new AbortController().signal,
  };
  await executor.observeToolInput(
    { id: "call", name: "graph_preview", delta: "first" },
    context,
  );
  expect(executor.previewCall("s", "call")?.input).toEqual({
    __streamingPreview: { data: { fragment: "first" } },
  });
  expect(executor.previewCall("other", "call")).toBeUndefined();
  await executor.observeToolInput(
    { id: "call", name: "graph_preview", delta: "", reset: true },
    context,
  );
  expect(executor.previewCall("s", "call")).toBeUndefined();
});
