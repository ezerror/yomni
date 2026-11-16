import { afterEach, expect, it, vi } from "vitest";
import type {
  PluginWorkspaceModeProps,
  WorkspaceModeSnapshot,
} from "@yomni/contracts";
import { executeAssistantOperation } from "../ui/operation-client";
import { client, configureClient } from "../ui/client";

afterEach(() => vi.useRealTimers());

function fixture(execute: ReturnType<typeof vi.fn>) {
  const controller = new AbortController();
  const api = {
    signal: controller.signal,
    command: { execute },
  } as unknown as PluginWorkspaceModeProps["api"];
  return { controller, api };
}

it("returns ordinary command results without starting a result poll", async () => {
  const execute = vi.fn(async () => ["one"]);
  const { api } = fixture(execute);
  expect(await executeAssistantOperation(api, "list")).toEqual(["one"]);
  expect(execute).toHaveBeenCalledExactlyOnceWith("yomni.app-assistants.ui", {
    operation: "list",
  });
});

it("waits beyond the slot deadline using separate short result requests", async () => {
  vi.useFakeTimers();
  const started = Date.now();
  const execute = vi.fn(async (_id, request) =>
    request.operation === "memoryManage"
      ? { kind: "operation", id: "job" }
      : Date.now() - started < 6000
        ? { status: "pending" }
        : { status: "succeeded", value: { extracted: 2 } },
  );
  const { api } = fixture(execute);
  const result = executeAssistantOperation(api, "memoryManage", {
    id: "one",
    operation: "extract",
  });
  const settled = vi.fn();
  void result.then(settled);
  await vi.advanceTimersByTimeAsync(5200);
  expect(settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  expect(await result).toEqual({ extracted: 2 });
  expect(
    execute.mock.calls
      .slice(1)
      .every(
        ([, request]) =>
          request.operation === "operationResult" && request.input.id === "job",
      ),
  ).toBe(true);
});

it.each([
  [{ status: "failed", code: "OPERATION_FAILED" }, "OPERATION_FAILED"],
  [
    { status: "failed", code: "OPERATION_UNAVAILABLE" },
    "OPERATION_UNAVAILABLE",
  ],
  [{ status: "cancelled" }, "OPERATION_CANCELLED"],
])("reports safe operation state %j", async (state, code) => {
  vi.useFakeTimers();
  const { api } = fixture(
    vi.fn(async (_id, request) =>
      request.operation === "memoryManage"
        ? { kind: "operation", id: "job" }
        : state,
    ),
  );
  const result = executeAssistantOperation(api, "memoryManage");
  const failed = expect(result).rejects.toMatchObject({ code });
  await vi.advanceTimersByTimeAsync(200);
  await failed;
});

it("keeps a pending operation on its original client and stops polling when that mode closes", async () => {
  vi.useFakeTimers();
  const first = fixture(
    vi.fn(async (_id, request) =>
      request.operation === "memorySave"
        ? { kind: "operation", id: "first-job" }
        : { status: "pending" },
    ),
  );
  configureClient(first.api, {} as WorkspaceModeSnapshot);
  const result = client.assistants.memory.save("one", {
    text: "Remember this",
  });
  const stopped = expect(result).rejects.toThrow("Mode closed");
  const second = fixture(vi.fn());
  configureClient(second.api, {} as WorkspaceModeSnapshot);
  await vi.advanceTimersByTimeAsync(400);
  expect(first.api.command.execute).toHaveBeenCalledWith(
    "yomni.app-assistants.ui",
    { operation: "operationResult", input: { id: "first-job" } },
  );
  expect(second.api.command.execute).not.toHaveBeenCalled();
  first.controller.abort(new Error("Mode closed"));
  await stopped;
  const calls = vi.mocked(first.api.command.execute).mock.calls.length;
  await vi.advanceTimersByTimeAsync(1000);
  expect(first.api.command.execute).toHaveBeenCalledTimes(calls);
});
