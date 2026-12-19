import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PluginUiChange, RunEvent, RunId, SessionId } from "@yomni/contracts";
vi.mock(
  "@yomni/ui-runtime/latest-refresh",
  () => import("../../../packages/ui-runtime/src/latest-refresh"),
);

const state = vi.hoisted(() => ({
  slot: 0, remember: false, values: [] as unknown[],
  listener: undefined as ((event: RunEvent) => void) | undefined,
  runs: vi.fn(), approvals: vi.fn(),
  effects: [] as (() => (() => void) | void)[],
  stops: [] as (() => void)[],
  changes: new Set<(event: PluginUiChange) => void>(),
  list: vi.fn(),
  projects: vi.fn(),
  assets: vi.fn(),
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect(effect: () => (() => void) | void) {
    state.effects.push(effect);
  },
  useRef: (value: unknown) => ({ current: value }),
  useState: (initial: unknown) => {
    if (!state.remember) return [initial, () => {}];
    const key = state.slot++;
    if (!(key in state.values)) state.values[key] = initial;
    return [state.values[key], (update: unknown) => {
      state.values[key] = typeof update === "function" ? update(state.values[key]) : update;
    }];
  },
}));
vi.mock("@yomni/plugin-sdk/application-clients", async () => ({
  ...(await vi.importActual<
    typeof import("../../../packages/plugin-sdk/src/application-clients")
  >("../../../packages/plugin-sdk/src/application-clients")),
  applicationServices: () => ({
    projects: { list: state.projects },
    tools: { approvals: state.approvals },
  }),
  scopedPlugins: () => ({ presentation: state.list, select: state.list, hostInjection: state.assets }),
  observePluginChanges(listener: (event: PluginUiChange) => void) {
    state.changes.add(listener);
    return () => state.changes.delete(listener);
  },
}));
vi.mock("@yomni/ui-runtime/theme", () => ({
  readThemePreferences: () => ({}),
  themePluginIdFor: () => undefined,
  THEME_CHANGE_EVENT: "theme-change",
  saveThemePreferences: vi.fn(),
}));
vi.mock("../ui/app/run-api", () => ({
  runApi: { list: state.runs, onEvent: (listener: (event: RunEvent) => void) => {
    state.listener = listener;
    return () => { state.listener = undefined; };
  } },
}));
import { HostInjections } from "../ui/app/HostInjections";
import { ConversationActivityProvider } from "../ui/features/conversations/useConversationActivity";

const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
function change(event: PluginUiChange) {
  for (const listener of state.changes) listener(event);
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", new EventTarget());
  state.remember = false;
  state.values = [];
  state.runs.mockReset().mockResolvedValue([]);
  state.approvals.mockReset().mockResolvedValue({ pending: [] });
  state.effects = [];
  state.stops = [];
  state.list.mockReset().mockResolvedValue({ plugins: [] });
  state.projects.mockReset().mockResolvedValue({ activeId: "project" });
  state.assets.mockReset().mockResolvedValue({});
});
afterEach(() => {
  for (const stop of state.stops) stop();
  expect(state.changes.size).toBe(0);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("keeps injection and interaction declarations across content updates while refreshing real directory changes", async () => {
  HostInjections({ projectId: "project", sessionId: "session" });
  ConversationActivityProvider({ children: null });
  for (const effect of state.effects) {
    const stop = effect();
    if (stop) state.stops.push(stop);
  }
  await flush();
  expect(state.list).toHaveBeenCalledWith({ declares: "hostInjection" });
  expect(state.list).toHaveBeenCalledTimes(2);
  change({ kind: "content", owner: "files", sessionId: "session" });
  change({ kind: "content", owner: "task" });
  change({ kind: "connections", owner: "provider" });
  change({ kind: "connections" });
  await flush();
  expect(state.list).toHaveBeenCalledTimes(2);
  for (const event of [
    { owner: "installed" },
    { owner: "enabled" },
    { owner: "binding" },
    { owner: "reimported", codeChanged: true },
    { kind: "connections" as const, owner: "reimported", codeChanged: true },
    {},
  ]) {
    change(event);
    await flush();
  }
  expect(state.list).toHaveBeenCalledTimes(14);
});

it("coalesces cold directory bursts and does not queue work for a released owner", async () => {
  let complete!: (value: { plugins: never[] }) => void;
  state.list.mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  HostInjections({ projectId: "project", sessionId: "session" });
  for (const effect of state.effects) {
    const stop = effect();
    if (stop) state.stops.push(stop);
  }
  for (let index = 0; index < 25; ++index) change({ owner: "directory" });
  expect(state.list).toHaveBeenCalledTimes(1);
  for (const stop of state.stops.splice(0)) stop();
  complete({ plugins: [] });
  await flush();
  expect(state.list).toHaveBeenCalledTimes(1);
});

it("invalidates an injection asset apply in flight and reads the latest directory once", async () => {
  const append = vi.fn();
  vi.stubGlobal("document", { head: { append }, createElement: vi.fn() });
  let assets!: (value: { stylesheet: string }) => void;
  state.assets.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        assets = resolve;
      }),
  );
  state.list
    .mockResolvedValueOnce({
      plugins: [
        {
          effectiveEnabled: true,
          granted: true,
          manifest: {
            id: "example.injection",
            hostInjection: {},
            permissions: ["yomni.host.inject"],
          },
        },
      ],
    })
    .mockResolvedValue({ plugins: [] });
  HostInjections({ projectId: "project", sessionId: "session" });
  for (const effect of state.effects) {
    const stop = effect();
    if (stop) state.stops.push(stop);
  }
  await flush();
  expect(state.assets).toHaveBeenCalledTimes(1);
  for (let index = 0; index < 20; ++index) change({ owner: "directory" });
  expect(state.list).toHaveBeenCalledTimes(1);
  assets({ stylesheet: "stale" });
  await flush();
  expect(state.list).toHaveBeenCalledTimes(2);
  expect(append).not.toHaveBeenCalled();
});

const sid = "conversation" as SessionId;
const first = { sessionId: sid, runId: "turn" as RunId };
const question = (id: string) => ({
  type: "tool.started", ...first, name: "ask_user_question", call: { id, name: "ask_user_question", input: {} },
} as const);
const finished = (id: string) => ({
  type: "tool.finished", ...first,
  message: { role: "tool", content: "ok", toolCallId: id, id: "done-" + id, createdAt: "" },
} as const);
async function activity(snapshot: unknown[] = []) {
  state.list.mockResolvedValue({ plugins: [{ toolDefinitions: [{ id: "ask_user_question", executionKind: "interaction" }] }] });
  state.runs.mockResolvedValue(snapshot);
  state.remember = true;
  const current = () => {
    state.slot = 0;
    return ConversationActivityProvider({ children: null }).props.value[sid];
  };
  current();
  for (const effect of state.effects) {
    const stop = effect();
    if (stop) state.stops.push(stop);
  }
  await flush();
  const approvals = async (sessions: string[]) => {
    state.approvals.mockResolvedValue({ pending: sessions.map(sessionId => ({ sessionId })) });
    await vi.advanceTimersByTimeAsync(1000);
    return current();
  };
  return { current, approvals, send: (event: RunEvent) => state.listener!(event) };
}

it.each(["question", "approval", "both"])(
  "shows the active conversation waiting state with %s and restores it after approval",
  async choice => {
    const { current, approvals, send } = await activity();
    send({ ...first, type: "run.started" });
    if (choice !== "approval") send(question("ask"));
    expect(current()).toBe(choice === "approval" ? "running" : "waiting");
    expect(await approvals(choice === "question" ? ["other"] : [sid])).toBe(choice === "question" ? "waiting" : "approval");
    expect(await approvals([])).toBe(choice === "approval" ? "running" : "waiting");
    send(finished("ask"));
    expect(current()).toBe("running");
  },
);

it("keeps both unanswered CLI questions across a parallel tool completion", async () => {
  const { send, current } = await activity();
  send({ ...first, type: "run.started" });
  send(question("one"));
  send(question("two"));
  send(finished("parallel"));
  expect(current()).toBe("waiting");
  send(finished("one"));
  expect(current()).toBe("waiting");
  send(finished("two"));
  expect(current()).toBe("running");
});

it("ignores a late question and old cancellation after a different turn resumes", async () => {
  const { send, current } = await activity([{ ...first, status: "running", awaitingInput: ["open"] }]);
  expect(current()).toBe("waiting");
  const next = { ...first, runId: "new" as RunId };
  send({ ...next, type: "run.started" });
  send({ ...first, type: "run.input.wait", toolCallId: "open", waiting: true });
  expect(current()).toBe("running");
  send({ ...next, type: "run.input.wait", toolCallId: "open", waiting: true });
  send({ ...first, type: "run.cancelled" });
  expect(current()).toBe("waiting");
  send({ ...next, type: "run.cancelled" });
  send({ ...next, type: "run.input.wait", toolCallId: "open", waiting: false });
  expect(current()).toBeUndefined();
});
