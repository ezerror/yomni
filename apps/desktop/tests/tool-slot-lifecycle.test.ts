import { expect, it, vi } from "vitest";
import { ServiceError } from "@anypal/plugin-host";
import type { AgentToolView } from "@anypal/contracts/agent-tools";
import { ToolSlotService } from "../src/main/plugin-surfaces/tool-slot-service";
import { hostIpcResult } from "../src/main/ipc/host-ipc-result";

const missing = () =>
  Object.assign(new Error("Tool call unavailable"), {
    code: "NOT_FOUND",
    source: "tool-presentation",
    retryable: false,
  });
it("cancels an opened preview when its record disappears while preserving unknown and real failures", async () => {
  let failure: Error | undefined;
  let signal!: AbortSignal;
  const view = vi.fn(async (_input, scope) => {
    signal = scope.signal;
    if (failure) throw failure;
    return {
      request: { id: "tool.result", tool: { name: "write", input: {} } },
      context: { sessionId: "session", runId: "run" },
      readOnly: true,
    } as AgentToolView;
  });
  const invoke = vi.fn(async () => "live");
  const service = new ToolSlotService({ toolSlotCall: invoke } as never, {
    view,
  });
  const binding = {
    sessionId: "session",
    callId: "preview",
    phase: "result" as const,
    locale: "en",
  };
  const opened = await service.open(1, binding);
  const call = (token: string = opened.token, sender = 1) =>
    hostIpcResult(() =>
      service.callTransport(sender, token, {
        operation: "snapshot",
        mount: "mount",
      }),
    );
  expect(await call()).toEqual({
    ok: true,
    value: { status: "ok", value: "live" },
  });
  failure = new Error("Tool call unavailable");
  await expect(call()).rejects.toBe(failure);
  failure = new ServiceError("UNAVAILABLE", "Provider unavailable");
  expect(await call()).toMatchObject({
    ok: false,
    error: { code: "UNAVAILABLE" },
  });
  failure = missing();
  expect(await call()).toEqual({ ok: true, value: { status: "cancelled" } });
  expect(signal.aborted).toBe(true);
  expect(await call()).toEqual({ ok: true, value: { status: "cancelled" } });
  await expect(call(opened.token, 2)).rejects.toThrow("closed");
  await expect(call("unknown")).rejects.toThrow("closed");
  expect(await hostIpcResult(() => service.open(1, binding))).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND", source: "tool-presentation" },
  });
  expect(invoke).toHaveBeenCalledTimes(1);
  service.closeOwner(1);
  await expect(call()).rejects.toThrow("closed");
});

it("keeps the original source cancellation when an in-flight hydrate fails after owner release", async () => {
  let reject!: (error: Error) => void;
  let pending = false;
  const service = new ToolSlotService({} as never, {
    view: async () => {
      if (pending)
        return await new Promise((_resolve, fail) => {
          reject = fail;
        });
      return {
        request: {},
        context: { sessionId: "session", runId: "run" },
        readOnly: true,
      } as AgentToolView;
    },
  });
  const opened = await service.open(1, {
    sessionId: "session",
    callId: "preview",
    phase: "result",
    locale: "en",
  });
  pending = true;
  const result = service.callTransport(1, opened.token, {
    operation: "snapshot",
    mount: "mount",
  });
  service.closeOwner(1);
  reject(new Error("Late provider failure"));
  expect(await result).toEqual({ status: "cancelled" });
});
