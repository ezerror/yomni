import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PluginUiChange } from "@anypal/contracts";
vi.mock(
  "@anypal/ui-runtime/latest-refresh",
  () => import("../../../packages/ui-runtime/src/latest-refresh"),
);

const state = vi.hoisted(() => ({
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
  useState: (value: unknown) => [value, () => {}],
}));
vi.mock("@anypal/plugin-sdk/application-clients", async () => ({
  ...(await vi.importActual<
    typeof import("../../../packages/plugin-sdk/src/application-clients")
  >("../../../packages/plugin-sdk/src/application-clients")),
  applicationServices: () => ({
    projects: { list: state.projects },
    tools: { approvals: async () => ({ pending: [] }) },
  }),
  scopedPlugins: () => ({ list: state.list, hostInjection: state.assets }),
  observePluginChanges(listener: (event: PluginUiChange) => void) {
    state.changes.add(listener);
    return () => state.changes.delete(listener);
  },
}));
vi.mock("@anypal/ui-runtime/theme", () => ({
  readThemePreferences: () => ({}),
  themePluginIdFor: () => undefined,
  THEME_CHANGE_EVENT: "theme-change",
  saveThemePreferences: vi.fn(),
}));
vi.mock("../ui/app/run-api", () => ({
  runApi: { list: async () => [], onEvent: () => () => {} },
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
            permissions: ["pal.host.inject"],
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
