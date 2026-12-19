import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PluginUiDescriptor, PluginUiRequest } from "@yomni/contracts";
import { domainProjectId } from "../ui/app/project-scope";
import { composerDraftKey } from "@yomni/plugin-sdk/composer-ui";

vi.mock("../../../packages/ui-runtime/src/page-transition", () => ({
  usePagePreparation: vi.fn(),
  usePageVisibility: () => true,
}));

// Execute the real provider and request effects without opening a browser.
const hooks = vi.hoisted(() => ({
  cursor: 0,
  values: [] as any[],
  effects: [] as (() => void)[],
  cleanups: [] as (() => void)[],
  context: undefined as any,
  defaultContext: undefined as any,
  readUi: vi.fn(),
  readTools: vi.fn(),
  projectGet: vi.fn(),
  platform: {
    ui: { uiRequest: vi.fn(), uiCommand: vi.fn(), uiUnmount: vi.fn() },
  },
}));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  function effectHook(effect: () => (() => void) | void, deps?: unknown[]) {
    const index = hooks.cursor++;
    const previous = hooks.values[index];
    if (
      previous?.deps && deps && previous.deps.length === deps.length &&
      deps.every((value, i) => Object.is(value, previous.deps[i]))
    )
      return;
    const entry = { deps, cleanup: undefined as (() => void) | undefined };
    hooks.values[index] = entry;
    hooks.effects.push(() => {
      previous?.cleanup?.();
      entry.cleanup = effect() || undefined;
      if (entry.cleanup) hooks.cleanups.push(entry.cleanup);
    });
  }
  return {
    ...react,
    createContext(value: unknown) {
      hooks.defaultContext = value;
      return react.createContext(value);
    },
    use: () => hooks.context ?? hooks.defaultContext,
    useContext: () => hooks.context ?? hooks.defaultContext,
    useState(initial: unknown) {
      const values = hooks.values;
      const index = hooks.cursor++;
      if (!(index in values))
        values[index] =
          typeof initial === "function" ? initial() : initial;
      return [
        values[index],
        (value: unknown) => {
          values[index] =
            typeof value === "function" ? value(values[index]) : value;
        },
      ];
    },
    useRef(initial: unknown) {
      return (hooks.values[hooks.cursor++] ??= { current: initial });
    },
    useMemo: (factory: () => unknown) => factory(),
    useCallback: (callback: unknown) => callback,
    useEffect: effectHook,
    useLayoutEffect: effectHook,
  };
});
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "en" }, t: (_key: string, fallback: string) => fallback }),
}));
vi.mock("@yomni/plugin-sdk/application-react-context", () => ({
  useApplicationPlatform: () => hooks.platform,
}));
vi.mock("@yomni/plugin-sdk/application-clients", () => ({
  useApplicationServices: () => ({ tools: { settings: hooks.readTools } }),
  scopedPlugins: (projectId?: string, sessionId?: string) => ({
    uiDirectory: () => hooks.readUi(projectId, sessionId),
    list: async () => ({ plugins: [] }),
  }),
  observePluginChanges: () => () => {},
  observeServiceEvents: () => () => {},
}));
import { PluginUiProvider } from "../../../packages/ui-runtime/src/features/plugin-ui/PluginUiProvider";
import { usePluginView } from "../../../packages/ui-runtime/src/features/plugin-ui/usePluginView";
import { scopedUiSession } from "../../../packages/ui-runtime/src/features/plugin-ui/catalog-refresh";

const descriptor = {
  id: "fixture.project-view",
  owner: "fixture",
  slot: "yomni.conversation.composer.dock",
  scope: "project",
} as PluginUiDescriptor;
const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
function begin() {
  hooks.cursor = 0;
  hooks.effects = [];
}
function effects() {
  for (const effect of hooks.effects) effect();
}
function provider(projectId: string, sessionId: string, inherit = false) {
  begin();
  const element = PluginUiProvider({
    projectId,
    sessionId,
    children: null,
    openConversation: async () => true,
    ...(!inherit ? { resolveProjectId: domainProjectId } : {}),
  });
  effects();
  return element.props.value;
}
function view() {
  begin();
  const result = usePluginView(
    descriptor.id,
    undefined,
    undefined,
    undefined,
    undefined,
    true,
  );
  effects();
  return result;
}
async function mount(projectId: string, sessionId = "") {
  provider(projectId, sessionId);
  await flush();
  hooks.context = provider(projectId, sessionId);
  // Each component has an independent hook state, as it does in React.
  hooks.values = [];
  view();
  await flush();
  return view();
}
beforeEach(() => {
  hooks.values = [];
  hooks.cleanups = [];
  hooks.context = undefined;
  hooks.readUi.mockReset().mockResolvedValue([descriptor]);
  hooks.readTools.mockReset().mockResolvedValue({ tools: [] });
  hooks.projectGet.mockReset().mockResolvedValue({ id: "project-a" });
  hooks.platform.ui.uiRequest
    .mockReset()
    .mockImplementation(async (request: PluginUiRequest) => {
      // The desktop resolves a project workspace before invoking a UI renderer.
      if (request.projectId) await hooks.projectGet(request.projectId);
      return { children: [] };
    });
  hooks.platform.ui.uiCommand.mockReset().mockResolvedValue(undefined);
  hooks.platform.ui.uiUnmount.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  for (const cleanup of hooks.cleanups) cleanup();
  vi.restoreAllMocks();
});

it.each(["independent", "recent"])(
  "does not resolve the %s navigation marker as a project on the initial UI mount",
  async (scope) => {
    const result = await mount(scope);
    expect(hooks.context.projectId).toBe(scope);
    expect(composerDraftKey(hooks.context.projectId)).toBe(
      composerDraftKey(scope),
    );
    expect(hooks.readUi).toHaveBeenCalledWith(undefined, undefined);
    expect(hooks.readTools).toHaveBeenCalledWith({ scope: {} });
    expect(hooks.platform.ui.uiRequest).toHaveBeenCalled();
    expect(hooks.platform.ui.uiRequest.mock.calls[0]![0]).not.toHaveProperty(
      "projectId",
    );
    expect(hooks.projectGet).not.toHaveBeenCalled();
    await result.act("prepare");
    await result.executeCommand("fixture.command", {});
    for (const cleanup of hooks.cleanups) cleanup();
    for (const operation of Object.values(hooks.platform.ui))
      for (const [request] of operation.mock.calls)
        expect(request).not.toHaveProperty("projectId");
  },
);

it("preserves an independent conversation while excluding the local marker from UI requests", async () => {
  const conversation = { id: "standalone" };
  const sessionId = scopedUiSession(
    domainProjectId("independent") ?? "",
    conversation,
  );
  expect(sessionId).toBe(conversation.id);
  await mount("independent", sessionId);
  expect(hooks.platform.ui.uiRequest.mock.calls[0]![0]).toMatchObject({
    sessionId: "standalone",
  });
  expect(hooks.projectGet).not.toHaveBeenCalled();
  expect(
    scopedUiSession(domainProjectId("project-a") ?? "", conversation),
  ).toBe("");
});

it("preserves real project/session identities and the owner's resolver in nested providers", async () => {
  await mount("project-a", "session-a");
  expect(hooks.platform.ui.uiRequest.mock.calls[0]![0]).toMatchObject({
    projectId: "project-a",
    sessionId: "session-a",
  });
  expect(hooks.projectGet).toHaveBeenCalledWith("project-a");
  expect(hooks.readTools).toHaveBeenCalledWith({
    scope: { projectId: "project-a", sessionId: "session-a" },
  });
  hooks.values = [];
  const nested = provider("independent", "child-session", true);
  expect(nested.resolveProjectId).toBe(domainProjectId);
  expect(nested.resolveProjectId("independent")).toBeUndefined();
  expect(nested.resolveProjectId("saved-project")).toBe("saved-project");
});

it("continues to report a real missing project instead of swallowing NOT_FOUND", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const missing = new Error("Project NOT_FOUND");
  hooks.projectGet.mockRejectedValue(missing);
  const result = await mount("deleted-project");
  expect(hooks.projectGet).toHaveBeenCalledWith("deleted-project");
  expect(console.warn).toHaveBeenCalledWith(
    "Plugin panel request failed", expect.objectContaining({ operation: "plugin.view.read", code: "Error" }),
  );
  expect(result.error).toContain("Reopen the view and try again");
  expect(result.error).not.toContain("Project NOT_FOUND");
  expect(result.view).toBeNull();
});
