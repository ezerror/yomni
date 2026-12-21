import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PluginSurfaceApi } from "@yomni/contracts";

type OpenEvent = Parameters<Parameters<PluginSurfaceApi["onOpenPanel"]>[0]>[0];
type CloseEvent = Parameters<Parameters<PluginSurfaceApi["onClosePanel"]>[0]>[0];
const hooks = vi.hoisted(() => ({
  cursor: 0,
  values: [] as any[],
  pending: [] as (() => void)[],
  effects: new Map<number, { deps?: readonly unknown[]; stop?: (() => void) | undefined }>(),
  sessionId: "session",
  projectId: "project",
  open: undefined as ((value: OpenEvent) => void) | undefined,
  close: undefined as ((value: CloseEvent) => void) | undefined,
  park: vi.fn(),
  load: vi.fn().mockResolvedValue(undefined),
  placement: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  const memo = (factory: () => unknown, deps: readonly unknown[]) => {
    const index = hooks.cursor++;
    const previous = hooks.values[index];
    if (!previous || !deps.every((value, i) => Object.is(value, previous.deps[i])))
      hooks.values[index] = { deps, value: factory() };
    return hooks.values[index].value;
  };
  const state = (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values))
      hooks.values[index] = typeof initial === "function" ? initial() : initial;
    return [hooks.values[index], (value: any) => {
      hooks.values[index] = typeof value === "function" ? value(hooks.values[index]) : value;
    }];
  };
  const effect = (run: () => (() => void) | void, deps?: readonly unknown[]) => {
    const index = hooks.cursor++;
    const previous = hooks.effects.get(index);
    if (previous && deps?.every((value, i) => Object.is(value, previous.deps?.[i]))) return;
    hooks.pending.push(() => {
      previous?.stop?.();
      hooks.effects.set(index, { deps, stop: run() || undefined });
    });
  };
  return {
    ...react,
    useState: state,
    useReducer: (reducer: (value: unknown) => unknown, initial: unknown) => {
      const [value, set] = state(initial);
      return [value, () => set(reducer)];
    },
    useRef: (initial: unknown) => (hooks.values[hooks.cursor++] ??= { current: initial }),
    useMemo: memo,
    useCallback: (callback: unknown, deps: readonly unknown[]) => memo(() => callback, deps),
    useEffect: effect,
    useLayoutEffect: effect,
  };
});
vi.mock("react-i18next", () => ({ useTranslation: () => ({ i18n: { language: "en" } }) }));
vi.mock("../src/features/panels/panel-placement", () => ({ parkPanelHost: hooks.park }));
vi.mock("../src/features/panels/workspace-storage", () => ({
  loadWorkspace: hooks.load,
  saveWorkspace: async () => {},
}));
vi.mock("../src/features/plugin-ui/PluginUiProvider", () => {
  const descriptors = [{ id: "example.panel", owner: "example", slot: "yomni.ui.panel", frontend: "panel" }];
  return { usePluginBinding: () => ({ descriptors, projectId: hooks.projectId, sessionId: hooks.sessionId, actions: {} }) };
});
vi.mock("@yomni/plugin-sdk/application-react-context", () => {
  const platform = {
    surfaces: {
      onPageScope: () => () => {},
      onOpenPanel: (listener: typeof hooks.open) => { hooks.open = listener; return () => { hooks.open = undefined; }; },
      onClosePanel: (listener: typeof hooks.close) => { hooks.close = listener; return () => { hooks.close = undefined; }; },
      resolvePanelPlacement: hooks.placement,
    },
  };
  return { useApplicationPlatform: () => platform };
});

import { PanelProvider } from "../src/features/panels/PanelProvider";
import { initialDockLayout, paneIds } from "../src/features/panels/dock-layout";

function render() {
  hooks.cursor = 0;
  hooks.pending = [];
  const element = PanelProvider({ children: null, ensureSession: async () => {}, conversationTitle: id => "Source " + id, mainPanelsEnabled: true });
  for (const effect of hooks.pending) effect();
  return element.props.value;
}

beforeEach(async () => {
  vi.useFakeTimers();
  hooks.cursor = 0;
  hooks.values = [];
  hooks.effects.clear();
  hooks.sessionId = "session";
  hooks.projectId = "project";
  hooks.park.mockClear();
  hooks.placement.mockClear();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", new EventTarget());
  render();
  await Promise.resolve();
  render();
});
afterEach(() => {
  for (const effect of hooks.effects.values()) effect.stop?.();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function openSplit() {
  render().openMain("example.panel", "Source", "source");
  const before = render();
  const source = before.activeMainPanel;
  hooks.open!({
    id: "example.panel", title: "Child", projectId: "project", sessionId: "session", resource: "child",
    split: { requestId: "placement", resource: "source", axis: "horizontal" },
  });
  const panels = render();
  expect(hooks.placement).toHaveBeenLastCalledWith("placement", true);
  const child = panels.activeMainPanel;
  expect(paneIds(panels.mainPanelTree ?? null)).toEqual([source, child]);
  return { panels, source, child };
}

it("keeps both main panes visible when selecting the other tab in their split group", () => {
  const { panels, source, child } = openSplit();
  hooks.park.mockClear();
  panels.selectMainPanel(source);
  const selected = render();
  expect(selected.activeMainPanel).toBe(source);
  expect(paneIds(selected.mainPanelTree ?? null)).toEqual([source, child]);
  expect(hooks.park).not.toHaveBeenCalled();
  selected.selectMainPanel("");
  render();
  expect(hooks.park).toHaveBeenCalledWith(source);
});

it("contracts the split and selects its surviving pane when the plugin closes the child", () => {
  const { source } = openSplit();
  hooks.close!({ id: "example.panel", sessionId: "session", resource: "child" });
  const closed = render();
  expect(closed.mainPanelTree).toBeUndefined();
  expect(closed.mainPanels.map(({ id }: { id: string }) => id)).toEqual([source]);
  expect(closed.activeMainPanel).toBe(source);
});

it("keeps main-pane closure tied to its originating conversation after switching chats", () => {
  const { source, child } = openSplit();
  hooks.sessionId = "other-session";
  render();
  const switched = render();
  switched.selectMainPanel(child);
  render();
  hooks.close!({ id: "example.panel", sessionId: "other-session", resource: "child" });
  expect(render().mainPanels).toHaveLength(2);
  hooks.close!({ id: "example.panel", sessionId: "session", resource: "child" });
  const closed = render();
  expect(closed.activeMainPanel).toBe(source);
  expect(closed.mainPanelTree).toBeUndefined();
  expect(closed.mainPanels.map(({ id }: { id: string }) => id)).toEqual([source]);
});

it("reads a hidden layout once without opening its panels and drops discarded reads", async () => {
  const first = render();
  hooks.load.mockClear();
  const abandon = first.prepareLayout("abandoned");
  abandon?.();
  const release = first.prepareLayout("second");
  await Promise.resolve();
  expect(hooks.load).toHaveBeenCalledTimes(2);
  expect(render().retained).toHaveLength(0);
  hooks.sessionId = "second";
  render();
  release?.();
  await Promise.resolve();
  expect(hooks.load).toHaveBeenCalledTimes(2);
  hooks.sessionId = "abandoned";
  render();
  expect(hooks.load).toHaveBeenCalledTimes(3);
});

it("publishes a prepared dock only when selected, without a second render", async () => {
  const layout = initialDockLayout();
  layout.visible.right = true;
  layout.activeTabs["right-root"] = "saved";
  layout.paneTabs["right-root"] = ["saved"];
  const first = render();
  hooks.load.mockResolvedValueOnce({
    version: 1, layout,
    tabs: [{ id: "example.panel", key: "saved", instance: "instance", title: "Saved", sessionId: "second" }],
  });
  first.prepareLayout("second");
  await Promise.resolve();
  expect(render().retained).toHaveLength(0);
  const slots = first.preparedSlots.getSnapshot();
  expect(slots.map(({ tab }) => tab.key)).toEqual(["saved"]);
  hooks.sessionId = "second";
  const current = render();
  expect(current.retained).toEqual(slots);
  expect(current.preparedSlots.getSnapshot()).toHaveLength(0);
});

it("bounds idle panels and rejects released or unrelated slots", async () => {
  const first = render();
  const pool = first.preparedSlots;
  const layout = initialDockLayout();
  layout.visible.right = true;
  layout.activeTabs["right-root"] = "one";
  layout.paneTabs["right-root"] = ["one"];
  const slots = ["a", "b", "c", "d"].map(sessionId => {
    const tab = { id: "plugin.panel", key: "one", title: "Saved", frontend: false, sessionId };
    pool.prepare(sessionId, "project", sessionId, { version: 1, layout, tabs: [tab] }, sessionId === "b");
    return tab;
  });
  expect(pool.isOpening(slots[0]!)).toBe(false);
  expect(pool.isOpening(slots[1]!)).toBe(true);
  expect(pool.claim("b", slots[0]!)).toBeUndefined();
  const promote = vi.fn();
  const release = pool.claim("a", slots[0]!, promote);
  expect(release).toBeTypeOf("function");
  expect(pool.claim("a", slots[0]!)).toBeUndefined();
  expect(pool.claim("b", slots[1]!)).toBeTypeOf("function");
  expect(pool.claim("c", slots[2]!)).toBeTypeOf("function");
  expect(pool.claim("d", slots[3]!)).toBeUndefined();
  const opening = pool.whenReady("a");
  const idle = pool.whenReady("b");
  expect(opening).toBeInstanceOf(Promise);
  expect(idle).toBeInstanceOf(Promise);
  expect(pool.whenReady("d")).toBeUndefined();
  pool.finish(slots[1]!);
  await idle;
  expect(pool.whenReady("b")).toBeUndefined();
  expect(pool.whenReady("a")).toBeInstanceOf(Promise);
  expect(promote).toHaveBeenCalledTimes(1);
  pool.release("a");
  await opening;
  expect(pool.whenReady("a")).toBeUndefined();
  release?.();
  expect(pool.claim("a", slots[0]!)).toBeUndefined();
  expect(pool.claim("d", slots[3]!)).toBeTypeOf("function");
});

it("only prepares metadata for a scoped, visible tab and releases it on eviction", async () => {
  const layout = initialDockLayout();
  layout.visible.right = true;
  layout.activeTabs["right-root"] = "one";
  layout.paneTabs["right-root"] = ["one", "two"];
  const first = render();
  const publish = vi.fn();
  const unsubscribe = first.preparedSlots.subscribe(publish);
  for (const [name, overrides] of Object.entries({
    wrongSession: { sessionId: "elsewhere" },
    wrongProject: { projectId: "elsewhere" },
    reconnect: { checkpoint: { reconnect: true, version: 1 } },
    local: { local: true },
    eligible: {},
  })) {
    const tab = { id: "plugin.panel", key: "one", title: "Saved", sessionId: name };
    hooks.load.mockResolvedValueOnce({
      version: 1, layout,
      tabs: [{ ...tab, ...overrides }, { ...tab, key: "two" }],
    });
    const release = first.prepareLayout(name);
    await Promise.resolve();
    expect(first.preparedSlots.getSnapshot().map(({ tab }) => tab.key))
      .toEqual(name === "eligible" ? ["one"] : []);
    release?.();
    expect(first.preparedSlots.getSnapshot()).toHaveLength(0);
  }
  unsubscribe();
  expect(publish).toHaveBeenCalledTimes(2);
});

it("keeps pinned ports at their source and routes new requests to the selected session", async () => {
  render().open("example.panel", "Original");
  const original = render();
  expect(original.canPinSidebar).toBe(true);
  original.toggleSidebarPin();
  hooks.sessionId = "other";
  const pinned = render();
  expect(pinned.workspaceKey).toBe(original.workspaceKey);
  expect(pinned.pinnedSidebarTitle).toBe("Source session");
  expect(pinned.tabs[0].sessionId).toBe("session");
  expect(pinned.sessionId).toBe("other");
  expect(pinned.needsDock("third")).toBe(true);
  hooks.open!({ id: "example.panel", title: "File", sessionId: "session", projectId: "project", resource: "file" });
  expect(render().tabs.map((tab: { sessionId: string }) => tab.sessionId)).toEqual(["session", "session"]);
  hooks.open!({ id: "example.panel", title: "Wrong", sessionId: "session", projectId: "foreign", resource: "wrong" });
  expect(render().tabs).toHaveLength(2);
  pinned.open("example.panel", "New");
  render();
  await Promise.resolve();
  const next = render();
  expect(next.workspaceKey).not.toBe(original.workspaceKey);
  expect(next.tabs[0].sessionId).toBe("other");
  expect(next.pinnedSidebarTitle).toBeUndefined();
  hooks.sessionId = "session";
  expect(render().tabs[0].title).toBe("Original");
});

it("drops the sidebar pin on a project change, including a return to the original project", () => {
  render().open("example.panel", "Original");
  render().toggleSidebarPin();
  expect(render().pinnedSidebarTitle).toBe("Source session");
  hooks.projectId = "other-project";
  expect(render().tabs).toHaveLength(0);
  hooks.projectId = "project";
  hooks.sessionId = "other";
  const other = render();
  expect(other.pinnedSidebarTitle).toBeUndefined();
  expect(other.tabs).toHaveLength(0);
});
