import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  PluginServiceMethod,
  PluginSlotSnapshot,
  ServiceCallContext,
  ToolContext,
} from "@anypal/contracts";
import { parsePluginManifest, PluginRuntime } from "@anypal/plugin-host";
import { assistantUi } from "../src/ui";
import type { AssistantService } from "../src/assistant-service";
import type { AssistantUiOperationReceipt } from "../shared/ui-operations";
import type { Conversation } from "../shared/types";

const runtimes: PluginRuntime[] = [];
const owner = "example.memory";
const command = {
  id: `${owner}.ui`,
  title: "Memory",
  visibility: "private" as const,
  readOnly: false,
  requiredPermissions: [],
  inputSchema: { type: "object" },
};
const kind = { id: `${owner}.mode`, version: 1, mode: "ui" as const };
const slot = {
  id: `${owner}.modes`,
  version: 1,
  kind: { id: kind.id, version: kind.version },
};
const contribution = {
  id: `${owner}.workspace`,
  target: { slot: slot.id, version: slot.version },
  commands: [command.id],
  content: {},
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
    const controller = new AbortController();
    setTimeout(
      () => controller.abort(new DOMException("Timed out", "TimeoutError")),
      milliseconds,
    );
    return controller.signal;
  });
});
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.close()));
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function later<T>(signal: AbortSignal, value: T, milliseconds = 6_001) {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve(value);
    }, milliseconds);
    signal.addEventListener("abort", stop, { once: true });
  });
}

async function fixture(
  methods: Record<string, PluginServiceMethod>,
  conversation: AssistantService["conversation"] = async () => {
    throw new Error("Unexpected assistant conversation call");
  },
) {
  const executions: ToolContext[] = [];
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "storage",
  );
  runtimes.push(runtime);
  const deletionListeners = new Set<(id: string) => Promise<void>>();
  const stopListeners = new Set<() => Promise<void>>();
  const service = {
    conversation,
    onDeletingSession: (listener: (id: string) => Promise<void>) => {
      deletionListeners.add(listener);
      return () => deletionListeners.delete(listener);
    },
    onStopping: (listener: () => Promise<void>) => {
      stopListeners.add(listener);
      return () => stopListeners.delete(listener);
    },
  } as AssistantService;
  runtime.add({
    manifest: parsePluginManifest({
      apiVersion: 1,
      id: owner,
      name: "Memory fixture",
      version: "1.0.0",
      main: "index.cjs",
      permissions: [],
      declarations: {
        provides: { commands: [command], kinds: [kind], slots: [slot] },
        consumes: { slots: [contribution] },
      },
    }),
    load: async () => ({
      activate: async (host) => {
        const ui = assistantUi(host, () => service);
        return {
          commands: [
            {
              ...command,
              run: (input, execution) => {
                executions.push(execution.context);
                return ui(input, execution, methods);
              },
            },
          ],
          kinds: [kind],
          slots: [slot],
          slotContributions: [contribution],
        };
      },
    }),
  });
  await runtime.reconcile(new Set([owner]));
  expect(runtime.list(), JSON.stringify(runtime.list())).toMatchObject([
    { state: "active" },
  ]);
  const lifetime = new AbortController();
  const mount = async (
    scope: Partial<ToolContext> = {},
    signal = lifetime.signal,
  ) => {
    const source = {
      key: `window:${scope.projectId ?? ""}:${scope.sessionId ?? ""}`,
      owner,
      context: {
        sessionId: "",
        runId: "",
        signal,
        ...scope,
      },
      request: { id: slot.id, sessionId: "", locale: "en" },
    };
    const call = (input: Parameters<typeof runtime.slotInstances.call>[1]) =>
      runtime.slotInstances.call(source, input, async () => "unused");
    const mounted = (await call({
      operation: "mount",
      slot: slot.id,
      context: {},
    })) as { id: string; snapshot: PluginSlotSnapshot };
    const invoke = (operation: string, input?: unknown) =>
      call({
        operation: "invoke",
        mount: mounted.id,
        handle: mounted.snapshot.contributions[0]!.handle,
        command: command.id,
        input: { operation, input },
      });
    return {
      invoke,
      result: (receipt: AssistantUiOperationReceipt) =>
        invoke("operationResult", { id: receipt.id }),
    };
  };
  return {
    runtime,
    mount,
    executions,
    deleteSession: async (id: string) => {
      await Promise.all([...deletionListeners].map((listener) => listener(id)));
    },
    ...(await mount()),
  };
}

it.each(["memoryManage", "memorySave", "memoryRemove"])(
  "%s returns a receipt through the real slot while work outlives cancellation of the original request",
  async (operation) => {
    let activeSignal: AbortSignal | undefined;
    const call = vi.fn(async (input, context: ServiceCallContext) => {
      activeSignal = context.signal;
      expect(context).toMatchObject({ caller: owner, depth: 0 });
      return later(context.signal, { saved: input });
    });
    const f = await fixture({ [operation]: { call } });
    const request = new AbortController();
    const bound = await f.mount({}, request.signal);
    const receipt = (await bound.invoke(operation, {
      id: "selected-memory",
    })) as AssistantUiOperationReceipt;
    const requestSignal = f.executions[0]!.signal;
    expect(receipt).toMatchObject({
      kind: "operation",
      id: expect.any(String),
    });
    expect(await f.result(receipt)).toEqual({ status: "pending" });
    await vi.advanceTimersByTimeAsync(5_001);
    expect(requestSignal.aborted).toBe(false);
    request.abort(new Error("Original UI request closed"));
    expect(requestSignal.aborted).toBe(true);
    expect(activeSignal?.aborted).toBe(false);
    expect(await f.result(receipt)).toEqual({ status: "pending" });
    await vi.advanceTimersByTimeAsync(1_001);
    expect(await f.result(receipt)).toEqual({
      status: "succeeded",
      value: { saved: { id: "selected-memory" } },
    });
    expect(call).toHaveBeenCalledOnce();
  },
);

it("keeps memory reads on the direct slot path without an implicit deadline and preserves caller cancellation", async () => {
  const f = await fixture({
    memoryInspect: {
      call: (_input, context) => later(context.signal, "late read"),
    },
    memoryList: { call: async () => ["memory"] },
  });
  expect(await f.invoke("memoryList")).toEqual(["memory"]);
  expect(f.runtime.tasks.list()).toEqual([]);
  const pending = expect(f.invoke("memoryInspect")).resolves.toBe("late read");
  await vi.advanceTimersByTimeAsync(6_002);
  await pending;
  expect(f.runtime.tasks.list()).toEqual([]);
  const request = new AbortController();
  const bound = await f.mount({}, request.signal);
  const cancelled = expect(bound.invoke("memoryInspect")).rejects.toThrow(
    "Read cancelled by caller",
  );
  await vi.advanceTimersByTimeAsync(1);
  request.abort(new Error("Read cancelled by caller"));
  await cancelled;
  expect(f.runtime.tasks.list()).toEqual([]);
});

it("returns safe operation failure codes instead of exposing the exception", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const f = await fixture({
    memoryManage: {
      call: async (_input, context) => {
        await later(context.signal, undefined);
        throw new Error("PRIVATE_PROVIDER_ERROR api_key=secret");
      },
    },
  });
  const receipt = (await f.invoke(
    "memoryManage",
  )) as AssistantUiOperationReceipt;
  await vi.advanceTimersByTimeAsync(6_002);
  expect(await f.result(receipt)).toEqual({
    status: "failed",
    code: "OPERATION_FAILED",
  });
  expect(f.runtime.tasks.list()).toMatchObject([{ status: "failed" }]);
});

it("uses host task cancellation for the running method", async () => {
  const f = await fixture({
    memoryManage: { call: (_input, context) => later(context.signal, "saved") },
  });
  const receipt = (await f.invoke(
    "memoryManage",
  )) as AssistantUiOperationReceipt;
  await vi.advanceTimersByTimeAsync(1);
  f.runtime.tasks.cancel(f.runtime.tasks.list()[0]!.id);
  await vi.advanceTimersByTimeAsync(1);
  expect(await f.result(receipt)).toEqual({ status: "cancelled" });
  expect(f.runtime.tasks.list()).toMatchObject([{ status: "cancelled" }]);
});

it("preserves the original host scope and does not reveal another scope's result", async () => {
  const call = vi.fn(async (input, context: ServiceCallContext) => {
    expect(context).toMatchObject({
      projectId: "project",
      sessionId: "session",
    });
    return input;
  });
  const f = await fixture({ memorySave: { call } });
  const bound = await f.mount({ projectId: "project", sessionId: "session" });
  const receipt = (await bound.invoke("memorySave", {
    text: "Private memory",
  })) as AssistantUiOperationReceipt;
  await vi.advanceTimersByTimeAsync(1);
  expect(await f.result(receipt)).toEqual({
    status: "failed",
    code: "OPERATION_UNAVAILABLE",
  });
  const otherSession = await f.mount({
    projectId: "project",
    sessionId: "other",
  });
  expect(await otherSession.result(receipt)).toEqual({
    status: "failed",
    code: "OPERATION_UNAVAILABLE",
  });
  expect(await bound.result(receipt)).toEqual({
    status: "succeeded",
    value: { text: "Private memory" },
  });
});

it("cancels work and discards receipts when the plugin is disabled", async () => {
  let activeSignal: AbortSignal | undefined;
  const f = await fixture({
    memoryManage: {
      call: (_input, context) => {
        activeSignal = context.signal;
        return later(context.signal, "late value");
      },
    },
  });
  const receipt = (await f.invoke(
    "memoryManage",
  )) as AssistantUiOperationReceipt;
  await vi.advanceTimersByTimeAsync(1);
  await f.runtime.reconcile(new Set());
  await vi.advanceTimersByTimeAsync(1);
  expect(activeSignal?.aborted).toBe(true);
  expect(f.runtime.tasks.list()).toMatchObject([{ status: "cancelled" }]);
  await f.runtime.reconcile(new Set([owner]));
  const replacement = await f.mount();
  expect(await replacement.result(receipt)).toEqual({
    status: "failed",
    code: "OPERATION_UNAVAILABLE",
  });
});

it("awaits the running callback's cleanup before completing session deletion", async () => {
  let cleaned = false;
  let activeSignal: AbortSignal | undefined;
  const f = await fixture({
    memoryManage: {
      call: async (_input, context) => {
        activeSignal = context.signal;
        await new Promise<void>((resolve) =>
          context.signal.addEventListener("abort", () => resolve(), {
            once: true,
          }),
        );
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
        cleaned = true;
      },
    },
  });
  const session = await f.mount({ sessionId: "session-without-project" });
  const receipt = (await session.invoke(
    "memoryManage",
  )) as AssistantUiOperationReceipt;
  await vi.advanceTimersByTimeAsync(1);
  expect(f.runtime.tasks.list()[0]!.binding).toEqual({
    sessionId: "session-without-project",
  });
  let deleted = false;
  const deletion = f.deleteSession("session-without-project").then(() => {
    deleted = true;
  });
  await vi.advanceTimersByTimeAsync(1);
  expect(activeSignal?.aborted).toBe(true);
  expect(deleted).toBe(false);
  expect(cleaned).toBe(false);
  await vi.advanceTimersByTimeAsync(50);
  await deletion;
  expect(cleaned).toBe(true);
  expect(await session.result(receipt)).toEqual({
    status: "failed",
    code: "OPERATION_UNAVAILABLE",
  });
});

it("expires completed results while leaving the memory data with its owner", async () => {
  const f = await fixture({
    memoryRemove: { call: async () => ({ removed: true }) },
  });
  const receipt = (await f.invoke(
    "memoryRemove",
  )) as AssistantUiOperationReceipt;
  await vi.advanceTimersByTimeAsync(10 * 60 * 1_000 + 1);
  expect(await f.result(receipt)).toEqual({
    status: "failed",
    code: "OPERATION_UNAVAILABLE",
  });
});

it("evicts old completed receipts without evicting an operation that is still running", async () => {
  const f = await fixture({
    memoryManage: { call: (_input, context) => later(context.signal, "saved") },
    memorySave: { call: async (input) => input },
  });
  const active = (await f.invoke(
    "memoryManage",
  )) as AssistantUiOperationReceipt;
  const receipts: AssistantUiOperationReceipt[] = [];
  for (let index = 0; index < 64; index++) {
    receipts.push(
      (await f.invoke("memorySave", { index })) as AssistantUiOperationReceipt,
    );
    await vi.advanceTimersByTimeAsync(1);
  }
  expect(await f.result(active)).toEqual({ status: "pending" });
  expect(await f.result(receipts[0]!)).toEqual({
    status: "failed",
    code: "OPERATION_UNAVAILABLE",
  });
  expect(await f.result(receipts.at(-1)!)).toEqual({
    status: "succeeded",
    value: { index: 63 },
  });
});

it("distinguishes ordinary conversations from assistant-owned conversations without starting a task", async () => {
  const conversation: Conversation = {
    id: "8c1ac330-e865-47ee-a474-a978112f2812" as Conversation["id"],
    title: "Conversation",
    messages: [],
    createdAt: "2026-10-30T00:00:00Z",
    updatedAt: "2026-10-30T00:00:00Z",
  };
  const identity = { id: "assistant", kind: "chat" as const };
  const read = vi
    .fn<AssistantService["conversation"]>()
    .mockResolvedValueOnce(conversation)
    .mockResolvedValueOnce({ ...conversation, assistant: identity });
  const f = await fixture({}, read);
  expect(await f.invoke("conversationOwnership", { id: conversation.id })).toBe(
    null,
  );
  expect(
    await f.invoke("conversationOwnership", { id: conversation.id }),
  ).toEqual(identity);
  expect(f.runtime.tasks.list()).toEqual([]);
  expect(read).toHaveBeenCalledWith(conversation.id);
});

it("reports missing or unreadable conversations separately from ordinary ownership", async () => {
  const read = vi
    .fn<AssistantService["conversation"]>()
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(new Error("PRIVATE_HISTORY_ERROR"));
  const f = await fixture({}, read);
  const input = { id: "8c1ac330-e865-47ee-a474-a978112f2812" };
  await expect(f.invoke("conversationOwnership", input)).rejects.toThrow(
    "This conversation is unavailable. Choose another conversation.",
  );
  await expect(f.invoke("conversationOwnership", input)).rejects.toThrow(
    "Couldn't read this conversation. Reopen it and try again.",
  );
});
