import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PluginUiChange, ProjectSnapshot } from "@yomni/contracts";
vi.mock(
  "@yomni/ui-runtime/latest-refresh",
  () => import("../../../packages/ui-runtime/src/latest-refresh"),
);

const state = vi.hoisted(() => ({
  effects: [] as (() => (() => void) | void)[],
  stops: [] as (() => void)[],
  setters: [] as ReturnType<typeof vi.fn>[],
  pluginListeners: new Set<(event: PluginUiChange) => void>(),
  projectListeners: new Set<(event: { snapshot: ProjectSnapshot }) => void>(),
  catalog: vi.fn(),
  projects: vi.fn(),
  snapshot: vi.fn(),
  changes: vi.fn(),
  stopProjects: vi.fn(),
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect(effect: () => (() => void) | void) {
    state.effects.push(effect);
  },
  useRef: (value: unknown) => ({ current: value }),
  useState(value: unknown) {
    const setter = vi.fn();
    state.setters.push(setter);
    return [value, setter];
  },
}));
vi.mock("@yomni/plugin-sdk/application-react-context", () => ({
  useApplicationPlatform: () => ({}),
}));
vi.mock("@yomni/plugin-sdk/application-clients", async () => ({
  ...(await vi.importActual<
    typeof import("../../../packages/plugin-sdk/src/application-clients")
  >("../../../packages/plugin-sdk/src/application-clients")),
  useApplicationServices: () => ({
    plugins: { select: state.catalog },
    projects: { list: state.projects, snapshot: state.snapshot, changes: state.changes },
  }),
  observePluginChanges(listener: (event: PluginUiChange) => void) {
    state.pluginListeners.add(listener);
    return () => state.pluginListeners.delete(listener);
  },
  observeServiceEvents(
    open: (signal: AbortSignal) => unknown,
    listener: (event: { snapshot: ProjectSnapshot }) => void,
  ) {
    open(new AbortController().signal);
    state.projectListeners.add(listener);
    return () => {
      state.stopProjects();
      state.projectListeners.delete(listener);
    };
  },
}));
vi.mock("../ui/features/errors/operation-error-events", () => ({
  reportOperationError: vi.fn(),
}));
import { useProjects } from "../ui/features/projects/useProjects";

const initial = { activeId: "project", items: [] };
const catalog = (provider?: string) => ({
  plugins: [
    {
      manifest: { id: "yomni.app-projects" },
      serviceConnections: [
        {
          alias: "projects",
          state: provider ? "connected" : "provider-disabled",
          binding: { provider, service: "projects" },
        },
      ],
    },
  ],
});
const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
const change = async (event: PluginUiChange) => {
  for (const listener of state.pluginListeners) listener(event);
  await flush();
};
beforeEach(() => {
  vi.clearAllMocks();
  state.effects = [];
  state.stops = [];
  state.setters = [];
  state.catalog.mockResolvedValue(catalog("provider"));
  state.projects.mockResolvedValue(initial);
  state.snapshot.mockResolvedValue({ revision: 1, snapshot: initial });
});
afterEach(() => {
  for (const stop of state.stops) stop();
  expect(state.pluginListeners.size).toBe(0);
  expect(state.projectListeners.size).toBe(0);
});
const mount = async (resolveInitialScope = false) => {
  const view = useProjects({ resolveInitialScope });
  for (const effect of state.effects) {
    const stop = effect();
    if (stop) state.stops.push(stop);
  }
  await flush();
  return view;
};

it("resolves the workspace's initial draft scope before plugin management data arrives", async () => {
  let catalogReady!: (value: unknown) => void;
  state.catalog.mockImplementationOnce(() => new Promise((resolve) => { catalogReady = resolve; }));
  await mount(true);
  expect(state.setters[0]).toHaveBeenLastCalledWith(initial);
  expect(state.changes).not.toHaveBeenCalled();
  catalogReady(catalog("provider"));
  await flush();
  expect(state.changes).toHaveBeenCalledOnce();
});

it("keeps project updates live without rereading the management catalog for content events", async () => {
  await mount();
  expect(state.catalog).toHaveBeenCalledTimes(1);
  expect(state.projects).toHaveBeenCalledTimes(1);
  expect(state.changes).toHaveBeenCalledTimes(1);
  expect(state.setters[0]).toHaveBeenLastCalledWith(initial);
  for (let i = 0; i < 12; i++)
    await change({ kind: "content", owner: "files", sessionId: "session" });
  await change({ kind: "content", owner: "tasks" });
  await change({ kind: "connections", owner: "unrelated-consumer" });
  expect(state.catalog).toHaveBeenCalledTimes(1);
  expect(state.projects).toHaveBeenCalledTimes(1);
  const updated = { activeId: "created-project", items: [] };
  for (const listener of state.projectListeners)
    listener({ snapshot: updated });
  expect(state.setters[0]).toHaveBeenLastCalledWith(updated);
  expect(state.catalog).toHaveBeenCalledTimes(1);

  for (const event of [
    { owner: "installed" },
    { owner: "enabled" },
    { owner: "binding" },
    { kind: "content" as const, owner: "reimported", codeChanged: true },
    {},
  ])
    await change(event);
  expect(state.catalog).toHaveBeenCalledTimes(6);
  expect(state.projects).toHaveBeenCalledTimes(6);
  expect(state.changes).toHaveBeenCalledTimes(1);
});

it("refreshes its own or unscoped connection records while preserving code-change invalidation", async () => {
  await mount();
  state.catalog.mockResolvedValue(catalog());
  await change({ kind: "connections", owner: "yomni.app-projects" });
  expect(state.catalog).toHaveBeenCalledTimes(2);
  expect(state.projectListeners.size).toBe(0);
  state.catalog.mockResolvedValue(catalog("replacement"));
  await change({ kind: "connections" });
  expect(state.catalog).toHaveBeenCalledTimes(3);
  expect(state.projectListeners.size).toBe(1);
  await change({ kind: "connections", owner: "unrelated", codeChanged: true });
  expect(state.catalog).toHaveBeenCalledTimes(4);
});

it("releases a disabled project binding and subscribes again after a real provider change", async () => {
  const view = await mount();
  state.catalog.mockResolvedValue(catalog());
  await change({ owner: "provider" });
  expect(state.stopProjects).toHaveBeenCalledTimes(1);
  expect(state.projectListeners.size).toBe(0);
  expect(state.setters[0]).toHaveBeenLastCalledWith({
    activeId: "",
    items: [],
  });
  expect(state.projects).toHaveBeenCalledTimes(1);

  state.catalog.mockResolvedValue(catalog("replacement"));
  await change({ owner: "provider", codeChanged: true });
  expect(state.changes).toHaveBeenCalledTimes(2);
  expect(state.projectListeners.size).toBe(1);
  expect(state.setters[0]).toHaveBeenLastCalledWith(initial);
  const action = vi.fn(async () => {});
  await view.perform(action);
  expect(action).toHaveBeenCalledOnce();
  expect(state.catalog).toHaveBeenCalledTimes(4);
  expect(state.projects).toHaveBeenCalledTimes(3);
});

it("coalesces directory bursts and keeps perform pending until the newest project snapshot", async () => {
  const view = await mount();
  let stale!: (value: unknown) => void, latest!: (value: unknown) => void;
  state.catalog
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          stale = resolve;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          latest = resolve;
        }),
    );
  let finished = false;
  const action = view
    .perform(async () => {})
    .then(() => {
      finished = true;
    });
  await flush();
  for (let index = 0; index < 30; ++index)
    for (const listener of state.pluginListeners)
      listener({ owner: "directory" });
  expect(state.catalog).toHaveBeenCalledTimes(2);
  stale(catalog());
  await flush();
  expect(state.catalog).toHaveBeenCalledTimes(3);
  expect(finished).toBe(false);
  expect(state.projectListeners.size).toBe(1);
  const snapshot = { activeId: "latest-project", items: [] };
  state.projects.mockResolvedValue(snapshot);
  latest(catalog("replacement"));
  await action;
  expect(state.setters[0]).toHaveBeenLastCalledWith(snapshot);
  expect(state.changes).toHaveBeenCalledTimes(2);
});
