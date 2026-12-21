import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PluginUiChange, ToolDefinition } from "@yomni/contracts";

vi.mock("../src/page-transition", () => ({ usePagePreparation: vi.fn() }));

const hooks = vi.hoisted(() => ({
  cursor: 0,
  values: [] as any[],
  pending: [] as (() => void)[],
  effects: new Map<
    number,
    { deps?: unknown[]; stop?: (() => void) | undefined }
  >(),
  listeners: new Set<(event: PluginUiChange) => void>(),
  toolListeners: new Set<() => void>(),
  runListeners: new Set<(event: any) => void>(),
  list: vi.fn(),
  presentation: undefined as (() => Promise<unknown>) | undefined,
  ui: vi.fn(),
  settings: vi.fn(),
  platform: {},
  services: undefined as any,
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useContext: () => ({ resolveProjectId: (value?: string) => value }),
  useState(initial: unknown) {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = initial;
    return [
      hooks.values[index],
      (value: any) => {
        hooks.values[index] =
          typeof value === "function" ? value(hooks.values[index]) : value;
      },
    ];
  },
  useRef(initial: unknown) {
    return (hooks.values[hooks.cursor++] ??= { current: initial });
  },
  useMemo(factory: () => unknown, deps: unknown[]) {
    const index = hooks.cursor++;
    const previous = hooks.values[index];
    if (
      !previous ||
      !deps.every((value, i) => Object.is(value, previous.deps[i]))
    )
      hooks.values[index] = { deps, value: factory() };
    return hooks.values[index].value;
  },
  useCallback(callback: unknown) {
    return callback;
  },
  useLayoutEffect(effect: () => void) {
    hooks.pending.push(effect);
  },
  useEffect(effect: () => (() => void) | void, deps?: unknown[]) {
    const index = hooks.cursor++;
    const previous = hooks.effects.get(index);
    if (
      previous &&
      deps?.every((value, i) => Object.is(value, previous.deps?.[i]))
    )
      return;
    hooks.pending.push(() => {
      previous?.stop?.();
      hooks.effects.set(index, { deps, stop: effect() || undefined });
    });
  },
}));
vi.mock("@yomni/plugin-sdk/application-react-context", () => ({
  useApplicationPlatform: () => hooks.platform,
}));
vi.mock("@yomni/plugin-sdk/application-clients", async (original) => ({
  ...(await original<
    typeof import("../../plugin-sdk/src/application-clients")
  >()),
  useApplicationServices: () => hooks.services,
  scopedPlugins: (projectId?: string, sessionId?: string) => ({
    presentation: hooks.presentation,
    list: () => hooks.list(projectId, sessionId),
    uiDirectory: () => hooks.ui(projectId, sessionId),
  }),
  observePluginChanges: (listener: (event: PluginUiChange) => void) => {
    hooks.listeners.add(listener);
    return () => hooks.listeners.delete(listener);
  },
  observeServiceEvents: (
    open: (signal: AbortSignal) => unknown,
    listener: () => void,
  ) => {
    const controller = new AbortController();
    open(controller.signal);
    hooks.toolListeners.add(listener);
    return () => {
      controller.abort();
      hooks.toolListeners.delete(listener);
    };
  },
}));
import { renderToStaticMarkup } from "react-dom/server";
import { PluginUiProvider, usePluginUi } from "../src/features/plugin-ui/PluginUiProvider";
import { affectsPluginDeclarations } from "@yomni/plugin-sdk/application-clients";

it.each([
  [{}, true],
  [{ owner: "changed" }, true],
  [{ kind: "content" }, false],
  [{ kind: "connections" }, false],
  [{ kind: "future-kind" }, true],
  [{ kind: "content", codeChanged: true }, true],
  [{ kind: "connections", codeChanged: true }, true],
] as const)(
  "classifies declaration invalidation conservatively for %j",
  (event, expected) => {
    expect(affectsPluginDeclarations(event as PluginUiChange)).toBe(expected);
  },
);

const resolveProjectId = (value?: string | null) => value || undefined;
const actions = {
  observeRunEvents(listener: (event: any) => void) {
    hooks.runListeners.add(listener);
    return () => hooks.runListeners.delete(listener);
  },
};
function render(projectId = "project", sessionId = "session", discoverTools = true, children: React.ReactNode = null) {
  hooks.cursor = 0;
  hooks.pending = [];
  const element = PluginUiProvider({
    projectId,
    sessionId,
    discoverTools,
    actions,
    resolveProjectId,
    children,
    openConversation: async () => true,
  });
  for (const effect of hooks.pending) effect();
  if (children) renderToStaticMarkup(element);
  return element.props.value;
}
it("can resume tool observation with the current session and its latest snapshot", async () => {
  const seen: unknown[] = [];
  function Probe({ active }: { active: boolean }) {
    const ui = usePluginUi({ select: "tools", observeTools: active, observeRevisions: false });
    seen.push([ui.sessionId, ui.toolsReady, ui.tools.map(tool => tool.id)]);
    return null;
  }
  render("project", "first", false);
  await flush();
  render("project", "first", false, <Probe active={false} />);
  render("project", "next", false, <Probe active={true} />);
  await flush();
  render("project", "next", false, <Probe active={true} />);
  expect(seen).toEqual([
    ["first", false, []],
    ["next", false, []],
    ["next", true, ["disabled.static"]],
  ]);
});

it("loads declared tool labels for history without discovering providers", async () => {
  render("project", "history", false);
  await flush();
  expect(render("project", "history", false).tools.map((value: ToolDefinition) => value.id))
    .toEqual(["disabled.static"]);
  expect(hooks.settings).not.toHaveBeenCalled();
  expect(hooks.toolListeners.size).toBe(0);
  change({ owner: "installed" });
  await flush();
  expect(hooks.list).toHaveBeenCalledTimes(2);
  expect(hooks.services.tools.changes).not.toHaveBeenCalled();
  render("project", "history", true);
  await flush();
  expect(hooks.settings).toHaveBeenCalledOnce();
  expect(hooks.toolListeners.size).toBe(1);
  render("project", "history", false);
  expect(hooks.toolListeners.size).toBe(0);
  render("project", "next", true);
  await flush();
  expect(hooks.settings).toHaveBeenCalledTimes(2);
  expect(hooks.toolListeners.size).toBe(1);
});
function change(event: PluginUiChange) {
  for (const listener of hooks.listeners) listener(event);
}
const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
const tool = (id: string) =>
  ({
    id,
    title: id,
    description: id,
    inputSchema: {},
    requiredPermissions: [],
  }) as ToolDefinition;
const snapshot = (...tools: ToolDefinition[]) => ({
  plugins: [{ toolDefinitions: tools }],
});
beforeEach(() => {
  hooks.values = [];
  hooks.presentation = undefined;
  hooks.list.mockReset().mockResolvedValue(snapshot(tool("disabled.static")));
  hooks.ui.mockReset().mockResolvedValue([]);
  hooks.settings.mockReset().mockResolvedValue({ tools: [] });
  hooks.services = { tools: { settings: hooks.settings, changes: vi.fn() } };
});
afterEach(() => {
  for (const effect of hooks.effects.values()) effect.stop?.();
  hooks.effects.clear();
  expect(hooks.listeners.size).toBe(0);
  expect(hooks.toolListeners.size).toBe(0);
  expect(hooks.runListeners.size).toBe(0);
});

it("refreshes content and run views without rereading ready management metadata", async () => {
  render();
  await flush();
  expect(render().tools.map((value: ToolDefinition) => value.id)).toEqual([
    "disabled.static",
  ]);
  const uiReads = hooks.ui.mock.calls.length;
  change({ kind: "connections", owner: "provider" });
  change({ kind: "connections" });
  await flush();
  expect(hooks.ui).toHaveBeenCalledTimes(uiReads);
  expect(hooks.list).toHaveBeenCalledTimes(1);
  expect(hooks.services.tools.changes).toHaveBeenCalledTimes(1);
  expect(render().revisions.provider).toBeUndefined();
  change({ kind: "content", owner: "files", sessionId: "session" });
  change({ kind: "content", owner: "tasks" });
  change({ kind: "content", owner: "other", sessionId: "unrelated" });
  await flush();
  expect(hooks.ui).toHaveBeenCalledTimes(uiReads);
  for (const listener of hooks.runListeners)
    listener({ type: "run.started", sessionId: "session" });
  await flush();
  const current = render();
  expect(current.revisions).toMatchObject({ files: 1, tasks: 1, "*": 1 });
  expect(current.revisions.other).toBeUndefined();
  expect(hooks.ui).toHaveBeenCalledTimes(uiReads + 1);
  expect(hooks.list).toHaveBeenCalledTimes(1);
  expect(hooks.settings).toHaveBeenCalledTimes(1);
});

it("refreshes genuine and legacy directory changes and merges dynamic tools with disabled static labels", async () => {
  render();
  await flush();
  for (const event of [
    {},
    { owner: "installed" },
    { owner: "enabled" },
    { owner: "binding" },
    { owner: "reimported", codeChanged: true },
    { kind: "connections" as const, owner: "reimported", codeChanged: true },
  ]) {
    change(event);
    await flush();
  }
  expect(hooks.list).toHaveBeenCalledTimes(7);
  expect(hooks.services.tools.changes).toHaveBeenCalledTimes(7);
  expect(hooks.toolListeners.size).toBe(1);
  expect(render().codeRevisions.reimported).toBe(2);
  hooks.settings.mockResolvedValue({
    tools: [{ definition: tool("dynamic.live") }],
  });
  for (const listener of hooks.toolListeners) listener();
  await flush();
  expect(render().tools.map((value: ToolDefinition) => value.id)).toEqual([
    "disabled.static",
    "dynamic.live",
  ]);
  expect(hooks.list).toHaveBeenCalledTimes(7);
  hooks.list.mockResolvedValue(snapshot(tool("replacement.static")));
  change({ owner: "reimported", codeChanged: true });
  await flush();
  expect(render().tools.map((value: ToolDefinition) => value.id)).toEqual([
    "replacement.static",
    "dynamic.live",
  ]);
});

it("does not discard pending tool metadata on content refresh or accept old-scope results", async () => {
  let oldTools!: (value: ReturnType<typeof snapshot>) => void;
  let oldUi!: (value: any[]) => void;
  hooks.list.mockImplementationOnce(
    () => new Promise((resolve) => (oldTools = resolve)),
  );
  hooks.ui.mockImplementationOnce(
    () => new Promise((resolve) => (oldUi = resolve)),
  );
  render();
  change({ kind: "content", sessionId: "session" });
  for (const listener of hooks.runListeners)
    listener({ type: "run.started", sessionId: "session" });
  expect(hooks.list).toHaveBeenCalledTimes(1);
  oldTools(snapshot(tool("ready.static")));
  await flush();
  expect(render().tools.map((value: ToolDefinition) => value.id)).toEqual([
    "ready.static",
  ]);
  let previous!: (value: ReturnType<typeof snapshot>) => void;
  hooks.list.mockImplementationOnce(
    () => new Promise((resolve) => (previous = resolve)),
  );
  change({ owner: "installed" });
  hooks.list.mockResolvedValue(snapshot(tool("next.scope")));
  render("next", "next-session");
  await flush();
  previous(snapshot(tool("old.scope")));
  oldUi([{ id: "old.scope" }]);
  await flush();
  const current = render("next", "next-session");
  expect(current.tools.map((value: ToolDefinition) => value.id)).toEqual([
    "next.scope",
  ]);
  expect(current.descriptors).toEqual([]);
});

it("rechecks access for each session without republishing unchanged dock descriptors", async () => {
  const item = { id: "fixture.panel", owner: "fixture", commands: ["a"] };
  hooks.ui.mockResolvedValueOnce([item]);
  render();
  await flush();
  const initial = render().descriptors;
  hooks.ui.mockResolvedValueOnce([structuredClone(item)]);
  render("project", "other");
  await flush();
  expect(hooks.ui).toHaveBeenLastCalledWith("project", "other");
  expect(render("project", "other").descriptors).toBe(initial);
  hooks.ui.mockResolvedValueOnce([{ ...item, commands: ["b"] }]);
  change({ owner: "fixture" });
  await flush();
  expect(render("project", "other").descriptors[0]?.commands).toEqual(["b"]);
});

it("starts one latest presentation read for a burst during initial discovery", async () => {
  let resolve!: (value: unknown) => void;
  const read = vi.fn().mockImplementationOnce(() => new Promise(done => { resolve = done; }))
    .mockResolvedValue({ ...snapshot(tool("latest")), ui: [] });
  hooks.presentation = read;
  render();
  change({ owner: "one" });
  change({ owner: "two" });
  change({ owner: "three" });
  expect(read).toHaveBeenCalledOnce();
  resolve({ ...snapshot(tool("stale")), ui: [] });
  await flush();
  await flush();
  expect(read).toHaveBeenCalledTimes(2);
  expect(hooks.list).not.toHaveBeenCalled();
  expect(hooks.ui).not.toHaveBeenCalled();
  expect(render().tools.map((value: ToolDefinition) => value.id)).toEqual(["latest"]);
  for (const listener of hooks.runListeners) listener({ type: "run.started", sessionId: "session" });
  await flush();
  expect(hooks.ui).toHaveBeenCalledOnce();
  expect(read).toHaveBeenCalledTimes(2);
});
