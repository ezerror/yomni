import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RunEvent } from "@anypal/contracts";
import { toolSlotAdmissionChanged } from "../src/features/plugin-ui/tool-slot-admission";

const hooks = vi.hoisted(() => ({
  effects: [] as (() => void | (() => void))[],
  mount: undefined as any,
  runs: new Set<(value: RunEvent) => void>(),
  ui: new Set<() => void>(),
}));
vi.mock("@anypal/plugin-sdk/application-clients", () => ({
  observePluginChanges: (listener: () => void) => {
    hooks.ui.add(listener);
    return () => hooks.ui.delete(listener);
  },
}));
vi.mock("@anypal/plugin-sdk/application-react-context", () => ({
  useApplicationPlatform: () => (globalThis as any).palPlatform,
}));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: () => [undefined, vi.fn()],
  useEffect: (effect: () => void | (() => void)) => hooks.effects.push(effect),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "en" } }),
}));
vi.mock("@anypal/ui", () => ({ AgentResultProvider: () => null }));
vi.mock("@anypal/plugin-sdk/slots", () => ({
  createSlotsApi: () => ({ mount: async () => hooks.mount }),
}));
vi.mock("../src/features/plugin-ui/PluginUiProvider", () => ({
  usePluginUi: () => ({
    sessionId: "session",
    actions: {
      observeRunEvents: (listener: (event: RunEvent) => void) => {
        hooks.runs.add(listener);
        return () => hooks.runs.delete(listener);
      },
    },
  }),
}));
vi.mock("../src/features/panels/PreviewLink", () => ({
  ToolResultLink: () => null,
}));
vi.mock("../src/contribution-platform", () => ({
  loadContributionComponent: vi.fn(),
}));
import { ToolPresentationSlot } from "../src/features/plugin-ui/ToolPresentationSlot";

const binding = {
  sessionId: "session",
  callId: "call",
  phase: "result" as const,
};
const event = (value: Record<string, unknown>) =>
  ({ sessionId: "session", runId: "run", ...value }) as RunEvent;
const noise = [
  { type: "model.text.delta", delta: "text" },
  { type: "model.thinking.delta", delta: "thinking" },
  { type: "run.metrics", metrics: {} },
  {
    type: "tool.input.delta",
    toolCallId: "call",
    name: "tool",
    deltaLength: 1,
  },
  { type: "tool.progress", toolCallId: "call", message: "progress" },
  { type: "model.message.phase", phase: "final_answer" },
  { type: "run.compaction", state: "completed" },
  { type: "run.input.queued" },
  { type: "run.queue.changed" },
  { type: "run.delegation.wait", waiting: true },
];
let cleanup: (() => void) | undefined;
beforeEach(() => {
  hooks.effects.length = 0;
  hooks.mount = {
    subscribe: vi.fn(() => vi.fn()),
    dispose: vi.fn(async () => {}),
  };
});
afterEach(async () => {
  cleanup?.();
  cleanup = undefined;
  await Promise.resolve();
  await Promise.resolve();
  vi.unstubAllGlobals();
});

function fixture() {
  const runs = hooks.runs;
  const ui = hooks.ui;
  const open = vi.fn<(...args: any[]) => Promise<{ token: string }>>();
  vi.stubGlobal("palPlatform", {
    ui: {
      toolSlotOpen: open,
      toolSlotCall: vi.fn(async () => null),
    },
  });
  return {
    open,
    start: (awaitingRecord = false) => {
      // Exercise the actual effect and async admission logic without a DOM renderer.
      ToolPresentationSlot({
        phase: "result",
        callId: "call",
        fallback: null,
        awaitingRecord,
      });
      cleanup = hooks.effects.at(-1)!() as typeof cleanup;
    },
    run: (value: Record<string, unknown>) => {
      for (const listener of runs) listener(event(value));
    },
    changed: () => {
      for (const listener of ui) listener();
    },
  };
}

it("keeps draft placeholders local until a preview or recorded call is available", async () => {
  const f = fixture();
  f.open.mockResolvedValue({ token: "ready" });
  f.start(true);
  f.changed();
  for (const item of noise) f.run(item);
  expect(f.open).not.toHaveBeenCalled();
  f.start();
  await vi.waitFor(() => expect(hooks.mount.subscribe).toHaveBeenCalledOnce());
  expect(f.open).toHaveBeenCalledOnce();
});

it("admits retries only for authoritative changes in the matching session/tool", () => {
  for (const item of noise)
    expect(toolSlotAdmissionChanged(event(item), binding)).toBe(false);
  const records = [
    { type: "tool.started", call: { id: "call" } },
    { type: "tool.finished", message: { toolCallId: "call" } },
    { type: "run.input.wait", toolCallId: "call", waiting: true },
    { type: "run.step.saved", messages: [{ toolCalls: [{ id: "call" }] }] },
    { type: "run.step.saved", messages: [{ toolCallId: "call" }] },
    ...["run.started", "run.completed", "run.cancelled", "run.failed"].map(
      (type) => ({ type }),
    ),
  ];
  for (const item of records) {
    expect(toolSlotAdmissionChanged(event(item), binding)).toBe(true);
    expect(
      toolSlotAdmissionChanged(event({ ...item, sessionId: "other" }), binding),
    ).toBe(false);
  }
  for (const item of [
    { type: "tool.started", call: { id: "other" } },
    { type: "tool.finished", message: { toolCallId: "other" } },
    { type: "run.input.wait", toolCallId: "other", waiting: true },
    { type: "run.step.saved", messages: [{ toolCalls: [{ id: "other" }] }] },
  ])
    expect(toolSlotAdmissionChanged(event(item), binding)).toBe(false);
});

it("does not confuse approval IDs with underlying tool-call IDs", () => {
  const approval = {
    ...binding,
    callId: "approval-id",
    phase: "approval" as const,
  };
  expect(
    toolSlotAdmissionChanged(
      event({
        type: "run.input.wait",
        toolCallId: "underlying-call",
        waiting: true,
      }),
      approval,
    ),
  ).toBe(true);
  expect(
    toolSlotAdmissionChanged(
      event({ type: "tool.started", call: { id: "underlying-call" } }),
      approval,
    ),
  ).toBe(true);
  for (const item of noise)
    expect(toolSlotAdmissionChanged(event(item), approval)).toBe(false);
});

it("mounts initially and does not retry a failed provider for thousands of stream deltas", async () => {
  const f = fixture();
  f.open
    .mockRejectedValueOnce(new Error("Tool provider unavailable"))
    .mockResolvedValue({ token: "second" });
  f.start();
  await vi.waitFor(() => expect(f.open).toHaveBeenCalledTimes(1));
  await Promise.resolve();
  for (let i = 0; i < 1000; i++) for (const item of noise) f.run(item);
  f.run({ type: "tool.started", call: { id: "other" } });
  await Promise.resolve();
  expect(f.open).toHaveBeenCalledTimes(1);
  f.run({ type: "tool.started", call: { id: "call" } });
  await vi.waitFor(() => expect(hooks.mount.subscribe).toHaveBeenCalledOnce());
  expect(f.open).toHaveBeenCalledTimes(2);
  f.changed();
  f.run({ type: "run.completed" });
  expect(f.open).toHaveBeenCalledTimes(2);
});

it("retains a relevant record received while the initial admission is pending", async () => {
  const f = fixture();
  let reject!: (error: Error) => void;
  f.open
    .mockReturnValueOnce(
      new Promise((_resolve, failed) => {
        reject = failed;
      }),
    )
    .mockResolvedValue({ token: "second" });
  f.start();
  f.run({ type: "tool.finished", message: { toolCallId: "call" } });
  f.run({ type: "run.step.saved", messages: [{ toolCallId: "call" }] });
  reject(new Error("Authoritative call not ready yet"));
  await vi.waitFor(() => expect(hooks.mount.subscribe).toHaveBeenCalledOnce());
  expect(f.open).toHaveBeenCalledTimes(2);
});

it("still retries provider availability changes without waiting for a run event", async () => {
  const f = fixture();
  f.open
    .mockRejectedValueOnce(new Error("Provider unavailable"))
    .mockResolvedValue({ token: "second" });
  f.start();
  await Promise.resolve();
  await Promise.resolve();
  f.changed();
  await vi.waitFor(() => expect(hooks.mount.subscribe).toHaveBeenCalledOnce());
  expect(f.open).toHaveBeenCalledTimes(2);
});
