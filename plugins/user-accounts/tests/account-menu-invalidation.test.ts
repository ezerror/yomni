import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  AccountSession,
  PluginUiChange,
  UserAccount,
} from "@yomni/contracts";
vi.mock(
  "@yomni/ui-runtime/latest-refresh",
  () => import("../../../packages/ui-runtime/src/latest-refresh"),
);

const state = vi.hoisted(() => ({
  effects: [] as (() => (() => void) | void)[],
  stops: [] as (() => void)[],
  pluginListeners: new Set<(event: PluginUiChange) => void>(),
  accountListeners: new Set<(session: AccountSession) => void>(),
  catalog: vi.fn(),
  commands: vi.fn(),
  session: vi.fn(),
  zoom: vi.fn(),
  updates: vi.fn(),
  readPreferences: vi.fn(),
  preferences: {
    mode: "light" as "light" | "dark",
    lightThemeId: "yomni",
    darkThemeId: "yomni",
  },
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect(effect: () => (() => void) | void) {
    state.effects.push(effect);
  },
  useState(value: unknown) {
    return [typeof value === "function" ? value() : value, state.updates];
  },
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
}));
vi.mock("@yomni/plugin-sdk/application-react-context", () => ({
  useApplicationPlatform: () => ({ window: { setZoom: state.zoom } }),
}));
vi.mock("@yomni/plugin-sdk/application-clients", async () => ({
  ...(await vi.importActual<
    typeof import("../../../packages/plugin-sdk/src/application-clients")
  >("../../../packages/plugin-sdk/src/application-clients")),
  useApplicationServices: () => ({ userAccounts: { session: state.session } }),
  scopedPlugins: () => ({ select: state.catalog, commands: state.commands }),
  scopedCommands: () => ({}),
  observePluginChanges(listener: (event: PluginUiChange) => void) {
    state.pluginListeners.add(listener);
    return () => state.pluginListeners.delete(listener);
  },
  observeAccountSession(listener: (session: AccountSession) => void) {
    state.accountListeners.add(listener);
    return () => state.accountListeners.delete(listener);
  },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "en" } }),
}));
vi.mock("@yomni/ui", () => ({
  useThemeSweep: () => (apply: () => void) => apply(),
}));
vi.mock("@yomni/ui/menu", () => ({ Menu: () => null }));
vi.mock("@yomni/ui/icons", () =>
  Object.fromEntries(
    [
      "Settings",
      "Palette",
      "LogOut",
      "UserRound",
      "PawPrint",
      "Languages",
      "Sun",
      "TextCursorInput",
      "Scaling",
      "Maximize2",
      "ArrowLeftRight",
    ].map((name) => [name, () => null]),
  ),
);
vi.mock("../ui/UserAvatar", () => ({ UserAvatar: () => null }));
vi.mock("../ui/account-ui", () => ({
  accountError: String,
  useAccountText: () => String,
}));
vi.mock("@yomni/ui-runtime/preference-storage", () => ({
  preferenceKey: (key: string) => key,
}));
vi.mock("@yomni/ui-runtime/theme", () => ({
  readThemePreferences: state.readPreferences,
  saveThemePreferences: vi.fn(),
  resolvedThemeMode: (mode: string) => mode,
  themeAppearance: () => ({
    typography: { uiFont: "system", uiSize: 14 },
    conversationWidthMode: "auto",
  }),
  THEME_CHANGE_EVENT: "fixture-theme-changed",
  isAvailableThemePlugin: (item: { manifest: { theme?: unknown } }) =>
    !!item.manifest.theme,
  codexThemePresets: {},
}));
import { AccountMenu } from "../ui/AccountMenu";

const flush = async () => {
  for (let turn = 0; turn < 8; turn++) await Promise.resolve();
};
const catalog = (name: string) => ({
  plugins: [{ manifest: { id: "example.theme", name, theme: { light: {} } } }],
});
const change = async (event: PluginUiChange) => {
  for (const listener of state.pluginListeners) listener(event);
  await flush();
};
const mount = async () => {
  AccountMenu({ projectId: "project", onSettings: vi.fn() });
  for (const effect of state.effects) {
    const stop = effect();
    if (stop) state.stops.push(stop);
  }
  await flush();
};
beforeEach(() => {
  vi.clearAllMocks();
  state.effects = [];
  state.stops = [];
  state.preferences = {
    mode: "light",
    lightThemeId: "yomni",
    darkThemeId: "yomni",
  };
  state.readPreferences.mockImplementation(() => state.preferences);
  state.catalog.mockResolvedValue(catalog("First theme"));
  state.commands.mockResolvedValue([]);
  state.session.mockResolvedValue({ user: null });
  state.zoom.mockResolvedValue(undefined);
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("localStorage", { getItem: () => null });
});
afterEach(() => {
  for (const stop of state.stops) stop();
  expect(state.pluginListeners.size).toBe(0);
  expect(state.accountListeners.size).toBe(0);
  vi.unstubAllGlobals();
});

it("keeps theme/command directories across content events and refreshes structural or code changes", async () => {
  await mount();
  expect(state.catalog).toHaveBeenCalledTimes(1);
  expect(state.commands).toHaveBeenCalledTimes(1);
  expect(state.updates).toHaveBeenCalledWith([
    { id: "plugin:example.theme", title: "First theme" },
  ]);
  for (let index = 0; index < 12; index++)
    await change({ kind: "content", owner: "example.theme" });
  await change({ kind: "content", owner: "other", sessionId: "session" });
  await change({ kind: "connections", owner: "example.theme" });
  await change({ kind: "connections" });
  expect(state.catalog).toHaveBeenCalledTimes(1);
  expect(state.commands).toHaveBeenCalledTimes(1);
  state.catalog.mockResolvedValue(catalog("Changed theme"));
  for (const event of [
    { owner: "installed" },
    { kind: "content" as const, owner: "example.theme", codeChanged: true },
    { kind: "connections" as const, owner: "example.theme", codeChanged: true },
    {},
  ])
    await change(event);
  expect(state.catalog).toHaveBeenCalledTimes(5);
  expect(state.commands).toHaveBeenCalledTimes(5);
  expect(state.updates).toHaveBeenCalledWith([
    { id: "plugin:example.theme", title: "Changed theme" },
  ]);
});

it("keeps account and theme-preference subscriptions live without rereading plugin directories", async () => {
  await mount();
  state.updates.mockClear();
  const user: UserAccount = {
    id: "fixture-user",
    email: "updated@example.com",
    displayName: "Updated user",
    createdAt: "2026-11-10T00:00:00Z",
  };
  for (const listener of state.accountListeners)
    listener({ user } as AccountSession);
  expect(state.updates).toHaveBeenCalledWith(user);
  state.preferences = { ...state.preferences, mode: "dark" };
  window.dispatchEvent(new Event("fixture-theme-changed"));
  expect(state.updates).toHaveBeenCalledWith(state.preferences);
  expect(state.catalog).toHaveBeenCalledTimes(1);
  expect(state.session).toHaveBeenCalledTimes(1);
  for (const stop of state.stops.splice(0)) stop();
  const calls = state.updates.mock.calls.length;
  window.dispatchEvent(new Event("fixture-theme-changed"));
  expect(state.updates.mock.calls).toHaveLength(calls);
});

it("coalesces structural bursts without committing a superseded theme snapshot", async () => {
  await mount();
  state.updates.mockClear();
  let first!: (value: unknown) => void, second!: (value: unknown) => void;
  state.catalog
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          first = resolve;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          second = resolve;
        }),
    );
  await change({ owner: "directory" });
  for (let index = 0; index < 20; ++index)
    for (const listener of state.pluginListeners)
      listener({ owner: "directory" });
  expect(state.catalog).toHaveBeenCalledTimes(2);
  first(catalog("Stale theme"));
  await flush();
  expect(state.catalog).toHaveBeenCalledTimes(3);
  expect(state.updates).not.toHaveBeenCalledWith([
    { id: "plugin:example.theme", title: "Stale theme" },
  ]);
  second(catalog("Latest theme"));
  await flush();
  expect(state.updates).toHaveBeenCalledWith([
    { id: "plugin:example.theme", title: "Latest theme" },
  ]);
});
