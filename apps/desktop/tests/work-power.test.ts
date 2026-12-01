import { expect, it, vi } from "vitest";
import { EventEmitter, on } from "node:events";
import { ServiceRegistry } from "@yomni/plugin-host";
import type { ConversationWorkflowRun } from "@yomni/contracts/conversation-workflow";
import type { ToolApprovalRequest } from "@yomni/contracts/mcp";
import type {
  PluginContext,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import { hasLocalAgentWork, WorkPower } from "../src/main/platform/work-power";
import { readWorkPowerSupply } from "../src/main/platform/work-power-supply";
import { workPowerSource } from "../src/main/platform/work-power-source";
import { writeJson } from "../src/main/infrastructure/atomic-json";

vi.mock("../src/main/infrastructure/atomic-json", () => ({
  readJson: vi.fn(async () => "never"),
  writeJson: vi.fn(async () => {}),
}));

const timestamp = "2026-11-30T10:00:00.000Z";
const snapshot = (
  state: Partial<ConversationWorkflowRun> = {},
): ConversationWorkflowRun => ({
  version: 1,
  runId: "run" as ConversationWorkflowRun["runId"],
  sessionId: "session" as ConversationWorkflowRun["sessionId"],
  status: "running",
  phase: "model",
  startedAt: timestamp,
  updatedAt: timestamp,
  eventSequence: 0,
  ...state,
});

it("holds one request only while the chosen mode and active work allow it", () => {
  const blocker = { start: vi.fn(() => 0), stop: vi.fn() };
  const power = new WorkPower(blocker);
  power.setWorking(true);
  expect(blocker.start).not.toHaveBeenCalled();
  power.setSupply("ac");
  power.setWorking(true);
  expect(blocker.start).toHaveBeenCalledExactlyOnceWith(
    "prevent-app-suspension",
  );
  power.setSupply("battery");
  expect(blocker.stop).toHaveBeenCalledExactlyOnceWith(0);
  power.setMode("always");
  expect(blocker.start).toHaveBeenCalledTimes(2);
  power.setSupply("unknown");
  power.setMode("never");
  expect(blocker.stop).toHaveBeenCalledTimes(2);
  power.setMode("always");
  power.setWorking(false);
  expect(blocker.stop).toHaveBeenCalledTimes(3);
  power.setWorking(true);
  power.close();
  power.setSupply("ac");
  power.setWorking(true);
  expect(blocker.start).toHaveBeenCalledTimes(4);
  expect(blocker.stop).toHaveBeenCalledTimes(4);
});

it("publishes selected mode and the system blocker state independently", () => {
  const power = new WorkPower({ start: () => 0, stop: () => {} });
  const notify = vi.fn();
  const unsubscribe = power.subscribe(notify);
  expect(power.status()).toEqual({ mode: "whenPluggedIn", active: false });
  power.setMode("always");
  power.setWorking(true);
  power.setWorking(true);
  power.setWorking(false);
  unsubscribe();
  power.setMode("never");
  expect(notify.mock.calls).toEqual([
    [{ mode: "always", active: false }],
    [{ mode: "always", active: true }],
    [{ mode: "always", active: false }],
  ]);
  expect(power.status()).toEqual({ mode: "never", active: false });
});

it("excludes orphaned history and pure waits, while counting actual parallel tools or runs", () => {
  const run = snapshot();
  const { eventSequence: _eventSequence, ...orphan } = run;
  expect(
    hasLocalAgentWork([orphan, snapshot({ status: "cancelled" })], []),
  ).toBe(false);
  const approval: Pick<ToolApprovalRequest, "runId" | "sessionId" | "call"> = {
    runId: run.runId,
    sessionId: run.sessionId,
    call: { id: "approve", name: "one-tool", input: {} },
  };
  const toolRun = snapshot({
    phase: "tool",
    awaitingInput: ["question"],
    toolCalls: [
      approval.call,
      { id: "question", name: "input", input: {} },
      { id: "work", name: "two-tool", input: {} },
    ],
  });
  expect(hasLocalAgentWork([toolRun], [approval])).toBe(true);
  const waiting = {
    ...toolRun,
    toolResults: [
      {
        id: "result",
        toolCallId: "work",
        role: "tool" as const,
        createdAt: timestamp,
        content: "finished",
      },
    ],
  };
  expect(hasLocalAgentWork([waiting], [approval])).toBe(false);
  expect(hasLocalAgentWork([waiting], [])).toBe(true);
  expect(
    hasLocalAgentWork(
      [snapshot({ awaitingChildren: true }), waiting],
      [approval],
    ),
  ).toBe(false);
  expect(
    hasLocalAgentWork(
      [waiting, snapshot({ runId: "other" as typeof run.runId })],
      [approval],
    ),
  ).toBe(true);
});

it("preserves unknown supply instead of treating it as AC on any platform", async () => {
  const signal = new AbortController().signal;
  const read = vi.fn<NonNullable<Parameters<typeof readWorkPowerSupply>[3]>>();
  read
    .mockResolvedValueOnce("Online\r\n")
    .mockResolvedValueOnce("Offline")
    .mockResolvedValueOnce("Unknown");
  await expect(
    readWorkPowerSupply("win32", "X:/Windows", signal, read),
  ).resolves.toBe("ac");
  await expect(
    readWorkPowerSupply("win32", "X:/Windows", signal, read),
  ).resolves.toBe("battery");
  await expect(
    readWorkPowerSupply("win32", "X:/Windows", signal, read),
  ).resolves.toBe("unknown");
  read
    .mockResolvedValueOnce("Now drawing from 'AC Power'\n")
    .mockResolvedValueOnce("Now drawing from 'Battery Power'\n");
  await expect(
    readWorkPowerSupply("darwin", undefined, signal, read),
  ).resolves.toBe("ac");
  await expect(
    readWorkPowerSupply("darwin", undefined, signal, read),
  ).resolves.toBe("battery");
  read.mockRejectedValueOnce(new Error("status unavailable"));
  await expect(
    readWorkPowerSupply("darwin", undefined, signal, read),
  ).resolves.toBe("unknown");
  await expect(
    readWorkPowerSupply("linux", undefined, signal, read),
  ).resolves.toBe("unknown");
  expect(read).toHaveBeenCalledTimes(6);
});

it("applies persisted settings and releases or reacquires on real run and approval event boundaries", async () => {
  const blocker = { start: vi.fn(() => 1), stop: vi.fn() };
  const power = new WorkPower(blocker);
  const owner = new AbortController();
  const run = snapshot();
  const call = { id: "call", name: "write", input: {} };
  let runs = [run];
  let pending: unknown[] = [];
  const events = new EventEmitter();
  const subscribe = async function* (event: string) {
    for await (const [value] of on(events, event, { signal: owner.signal }))
      yield value;
  };
  const host = {
    storagePath: "D:/test-work-power",
    signal: owner.signal,
    lifetime: { defer() {} },
    services: {
      runs: { call: async () => runs, subscribe },
      tools: { call: async () => ({ pending }), subscribe },
    },
  } as unknown as PluginContext;
  try {
    const source = workPowerSource(power);
    const { activate } = await source.load();
    const result = await activate(host);
    if (!result?.services)
      throw new Error("Expected work-power service contributions");
    const registry = new ServiceRegistry(() => true);
    registry.register(source.manifest.id, result.services, owner.signal);
    const [serviceId] = Object.keys(source.manifest.provides ?? {});
    const service = serviceId && registry.resolve(serviceId);
    if (!service)
      throw new Error("The advertised work-power service must be registered");
    const { methods } = service;
    const scope = { signal: owner.signal } as ServiceCallContext;
    await expect(methods.get!.call({}, scope)).resolves.toBe("never");
    expect(blocker.start).not.toHaveBeenCalled();
    await expect(methods.set!.call("always", scope)).resolves.toBe("always");
    expect(writeJson).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(blocker.start).toHaveBeenCalledTimes(1));
    runs = [snapshot({ phase: "tool", toolCalls: [call] })];
    pending = [{ runId: run.runId, sessionId: run.sessionId, call }];
    events.emit("changed", {});
    await vi.waitFor(() => expect(blocker.stop).toHaveBeenCalledTimes(1));
    pending = [];
    events.emit("changed", {});
    await vi.waitFor(() => expect(blocker.start).toHaveBeenCalledTimes(2));
    runs = [snapshot({ status: "completed" })];
    events.emit("event", { type: "run.completed" });
    await vi.waitFor(() => expect(blocker.stop).toHaveBeenCalledTimes(2));
    runs = [run];
    events.emit("event", { type: "run.started" });
    await vi.waitFor(() => expect(blocker.start).toHaveBeenCalledTimes(3));
  } finally {
    owner.abort();
  }
  expect(blocker.stop).toHaveBeenCalledTimes(3);
});
