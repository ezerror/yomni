import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PluginUiRequest } from "@yomni/contracts";

const hooks = vi.hoisted(() => ({
  cursor: 0,
  values: [] as unknown[],
  effects: new Map<
    number,
    { deps: unknown[]; stop?: (() => void) | undefined }
  >(),
  pending: [] as (() => void)[],
  listeners: new Set<(event: { owner?: string; kind?: "content" }) => void>(),
  catalog: vi.fn(),
  resolver: vi.fn<(scope?: string | null) => string | undefined>(),
  open: vi.fn(),
  call: vi.fn(),
  load: vi.fn(),
  theme: { mode: "light", colors: {} },
  platform: {} as Record<string, unknown>,
  header: undefined as undefined | { request: object; observe(path?: string): void },
  preparation: [] as { pending: boolean; error?: unknown }[],
}));
function unused() {}
vi.mock("react", async (original) => {
  const effect = (run: () => (() => void) | undefined, deps: unknown[]) => {
    const index = hooks.cursor++;
    const previous = hooks.effects.get(index);
    if (
      previous &&
      deps.length === previous.deps.length &&
      deps.every((value, i) => Object.is(value, previous.deps[i]))
    )
      return;
    hooks.pending.push(() => {
      previous?.stop?.();
      hooks.effects.set(index, { deps, stop: run() });
    });
  };
  return {
    ...(await original<typeof import("react")>()),
    useContext: (context: unknown) => context === PreparationContext ? testPage :
      context === HeaderWorkspace ? hooks.header : undefined,
    useCallback: (callback: unknown) => callback,
    useMemo(factory: () => unknown, deps: unknown[]) {
      const index = hooks.cursor++;
      const previous = hooks.values[index] as { deps: unknown[]; value: unknown } | undefined;
      if (previous && deps.every((d, i) => Object.is(d, previous.deps[i])))
        return previous.value;
      const value = factory();
      hooks.values[index] = { deps, value };
      return value;
    },
    useRef(initial: unknown) {
      const index = hooks.cursor++;
      if (!(index in hooks.values)) hooks.values[index] = { current: initial };
      return hooks.values[index];
    },
    useState(initial: unknown) {
      const index = hooks.cursor++;
      if (!(index in hooks.values))
        hooks.values[index] =
          typeof initial === "function" ? initial() : initial;
      return [
        hooks.values[index],
        (value: unknown) => {
          hooks.values[index] =
            typeof value === "function" ? value(hooks.values[index]) : value;
        },
      ];
    },
    useEffect: effect,
    useLayoutEffect: effect,
  };
});
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "en" },
    t: (key: string, { defaultValue }: { defaultValue: string }) =>
      key === "terminal.launch.executable"
        ? "Check the configured shell."
        : defaultValue,
  }),
}));
vi.mock("../src/page-transition", () => ({
  usePagePreparation: (pending: boolean, error?: unknown) =>
    hooks.preparation.push({ pending, error }),
  usePageVisibility: () => true,
}));
vi.mock("@yomni/plugin-sdk/application-react-context", () => ({
  useApplicationPlatform: () => hooks.platform,
  ApplicationPlatformProvider: () => null,
}));
vi.mock("@yomni/plugin-sdk/application-clients", async (original) => ({
  ...(await original<typeof import("@yomni/plugin-sdk/application-clients")>()),
  observePluginChanges: (listener: (event: { owner?: string; kind?: "content" }) => void) => {
    hooks.listeners.add(listener);
    return () => hooks.listeners.delete(listener);
  },
  observePublicInteractions: () => () => {},
  scopedPlugins: () => ({ ui: hooks.catalog }),
}));
vi.mock("../src/features/plugin-ui/PluginUiProvider", () => ({
  usePluginUi: () => ({
    codeRevisions: {},
    actions: {},
    resolveProjectId: hooks.resolver,
  }),
}));
vi.mock("../src/features/plugin-ui/HostToolRenderer", () => ({
  loadRenderer: (...args: unknown[]) => hooks.load(...args),
}));
vi.mock("../src/features/plugin-ui/HostPanelErrorBoundary", () => ({
  HostPanelErrorBoundary: () => null,
}));
vi.mock("../src/features/plugin-ui/host-panel-overlay", () => ({
  createHostPanelOverlay: vi.fn(() => ({ dispose: vi.fn() })),
}));
vi.mock("@yomni/plugin-sdk/public-interaction-view", () => ({
  mountPublicInteractions: vi.fn(),
}));
vi.mock("@yomni/plugin-sdk/public-capabilities", () => ({
  createPublicCapabilities: () => ({}),
}));
vi.mock("@yomni/ui/primitives", () => ({ Button: () => null }));
vi.mock("@yomni/ui/plugin-module", () => ({
  loadPluginComponent: vi.fn(),
  preparePluginDependencies: vi.fn(async () => {}),
}));
vi.mock("@yomni/ui/public-dialog-styles", () => ({
  focusRingReset: "",
  publicDialogStyles: "",
}));
vi.mock("@yomni/ui/scroll-area.css?inline", () => ({ default: "" }));
vi.mock("../src/theme", () => ({
  pluginThemeSnapshot: () => hooks.theme,
  THEME_CHANGE_EVENT: "theme",
  THEME_PACK_CHANGE_EVENT: "theme-pack",
}));
import { Button } from "@yomni/ui/primitives";
import { HeaderWorkspace, workspaceObserver } from "../src/features/plugin-ui/header-workspace";
import { PreparationContext } from "../src/preparation-context";
const testPage = {
  update(_token: object, pending: boolean, error?: unknown) {
    hooks.preparation.push({ pending, error });
  },
  remove: vi.fn(),
};
import { HostPanelRenderer } from "../src/features/plugin-ui/HostPanelRenderer";

const ReadyPanel = () => null;
const view = { title: "Clock", children: [], data: { ready: true } };
const request = (projectId: string, locale = "en"): PluginUiRequest => ({
  id: "fixture.clock",
  projectId,
  sessionId: "session",
  locale,
  resource: JSON.stringify({ path: "clock-resource" }),
});
function render(
  input: PluginUiRequest,
  onOpenFailure?: (cause: unknown) => void,
) {
  hooks.cursor = 0;
  hooks.pending = [];
  const tree = HostPanelRenderer({
    request: input,
    owner: "fixture",
    onOpenFailure,
  });
  const pending = nodes(tree).find(node => node.type === "div" && node.props.hidden && node.props.ref);
  if (pending) pending.props.ref.current = { attachShadow: () => ({}) };
  for (const effect of hooks.pending) effect();
  return tree;
}
type Node = { type: unknown; props: Record<string, any> };
function nodes(tree: unknown): Node[] {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== "object" || !("props" in tree)) return [];
  const node = tree as Node;
  return [node, ...nodes(node.props.children)];
}
function text(tree: unknown): string {
  if (typeof tree === "string") return tree;
  if (Array.isArray(tree)) return tree.map(text).join("");
  if (tree && typeof tree === "object" && "props" in tree)
    return text((tree as Node).props.children);
  return "";
}
const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
beforeEach(() => {
  hooks.listeners.clear();
  hooks.catalog
    .mockReset()
    .mockResolvedValue([{ owner: "fixture", id: "fixture.clock" }]);
  hooks.values = [];
  hooks.effects.clear();
  hooks.preparation = [];
  hooks.header = undefined;
  hooks.resolver
    .mockReset()
    .mockImplementation((scope) =>
      scope && !["independent", "recent"].includes(scope) ? scope : undefined,
    );
  hooks.open.mockReset().mockImplementation(async (input: PluginUiRequest) => ({
    token: `token-${hooks.open.mock.calls.length}`,
    slot: "panel",
    view,
    ...(input.projectId ? { projectId: input.projectId } : {}),
  }));
  hooks.call.mockReset().mockResolvedValue(view);
  hooks.load.mockReset().mockResolvedValue(ReadyPanel);
  hooks.platform = {
    ui: { hostPanelOpen: hooks.open, hostPanelCall: hooks.call, hostRenderer: vi.fn().mockResolvedValue("source") },
  };
  vi.stubGlobal("window", {
    addEventListener: unused,
    removeEventListener: unused,
  });
  vi.spyOn(console, "warn").mockImplementation(unused);
});
afterEach(async () => {
  for (const effect of hooks.effects.values()) effect.stop?.();
  hooks.effects.clear();
  await flush();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("takes the bound header's workspace only from its own live admission", async () => {
  const input = request("project-a");
  const observe = vi.fn();
  hooks.header = { request: input, observe };
  hooks.open.mockResolvedValueOnce({ token: "first", view, slot: "panel", workspacePath: "/one" });
  render(input);
  await flush();
  expect(observe).toHaveBeenCalledWith("/one");
  hooks.open.mockResolvedValueOnce({ token: "other", view, slot: "panel", workspacePath: "/two" });
  render(request("project-b"));
  await flush();
  expect(observe).toHaveBeenCalledTimes(1);
});

it("ignores a stale header admission after a scope switch", async () => {
  const input = request("project-a");
  const observe = vi.fn();
  hooks.header = { request: input, observe };
  let admit!: () => void;
  hooks.open.mockImplementationOnce(() => new Promise(resolve => {
    admit = () => resolve({ token: "token-1", slot: "panel", view, workspacePath: "/old" });
  }));
  render(input);
  await flush();
  render(request("project-b"));
  admit();
  await flush();
  expect(observe).not.toHaveBeenCalled();
  expect(hooks.call).toHaveBeenCalledWith("token-1", "close", undefined);
});

it("rebinds once for a changed workspace in either arrival order, including unbound scopes", () => {
  for (const [first, next] of [[undefined, "/one"], ["/one", undefined], ["/two", "/one"]]) {
    const rebind = vi.fn();
    const observe = workspaceObserver(rebind);
    observe(first);
    observe(first ?? "");
    expect(rebind).not.toHaveBeenCalled();
    observe(next);
    observe(first);
    observe(next);
    expect(rebind).toHaveBeenCalledTimes(1);
  }
});

it("passes the actual open failure once to the requesting panel without printing it in the page", async () => {
  const failure = new Error(
    "Error invoking remote method 'plugins:host-panel-open': Error: TERMINAL_PENDING: PRIVATE",
  );
  hooks.open.mockRejectedValueOnce(failure);
  const notify = vi.fn();
  const input = request("project-a");
  render(input, notify);
  await flush();
  const tree = render(input, notify);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify).toHaveBeenCalledWith(failure);
  expect(text(tree)).not.toMatch(/TERMINAL_PENDING|PRIVATE|host-panel-open/);
  expect(text(tree)).not.toContain("Check the shell");
});

it("shows a safe shell hint only for a classified ordinary terminal failure", async () => {
  hooks.open.mockRejectedValueOnce(
    new Error("RemoteHostError: TERMINAL_EXECUTABLE: ENOENT PRIVATE"),
  );
  const input = request("project-a");
  render(input);
  await flush();
  const message = text(render(input));
  expect(message).toContain("Check the configured shell.");
  expect(message).toContain("Retry");
  expect(message).not.toMatch(/TERMINAL_|PRIVATE|RemoteHostError|ENOENT/);
});

it.each(["independent", "recent", "project-a"])(
  "opens %s through the owner's resolver and keeps real scope and resource data",
  async (scope) => {
    const input = request(scope);
    render(input);
    await flush();
    const tree = render(input);
    expect(hooks.resolver).toHaveBeenCalledWith(scope);
    const sent = hooks.open.mock.calls[0]![0];
    expect(sent).toMatchObject({
      id: input.id,
      sessionId: input.sessionId,
      locale: input.locale,
      resource: input.resource,
    });
    if (scope === "project-a") expect(sent.projectId).toBe(scope);
    else expect(sent).not.toHaveProperty("projectId");
    expect(hooks.load).toHaveBeenCalledOnce();
    expect(hooks.load.mock.calls[0]!.slice(0, 3)).toEqual([
      input.id,
      scope === "project-a" ? scope : undefined,
      0,
    ]);
    const panel = nodes(tree).find((node) => node.props.entry);
    expect(panel).toBeDefined();
    expect(panel!.props.entry.renderer).toBe(ReadyPanel);
    expect(panel!.props.snapshot.view).toBe(view);
    expect(panel!.props.entry.sessionId).toBe("session");
    expect(await panel!.props.entry.api.snapshot()).toMatchObject({ view });
    expect(nodes(tree).some((node) => node.props.role === "alert")).toBe(false);
  },
);

it.each([true, false])("replays only matching changes while a workbench loads (changed=%s)", async (changed) => {
  const input = request("project");
  hooks.open.mockResolvedValueOnce({ token: "book", view, slot: "workbench" });
  let finish!: () => void;
  hooks.load.mockReturnValueOnce(new Promise(resolve => {
    finish = () => resolve(ReadyPanel);
  }));
  render(input);
  await flush();
  const notify = (owner: string) => {
    for (const listener of hooks.listeners) listener({ owner, kind: "content" });
  };
  notify("another");
  if (changed) {
    notify("fixture");
    notify("fixture");
  }
  finish();
  await flush();
  const api = nodes(render(input)).find(node => node.props.active)!.props.entry.api;
  const discarded = vi.fn(), listener = vi.fn();
  api.onChanged(discarded)();
  const stop = api.onChanged(listener);
  await flush();
  expect(discarded).not.toHaveBeenCalled();
  expect(listener).toHaveBeenCalledTimes(changed ? 1 : 0);
  notify("fixture");
  stop();
  notify("fixture");
  await flush();
  expect(listener).toHaveBeenCalledTimes(changed ? 2 : 1);
  expect(hooks.open).toHaveBeenCalledTimes(1);
});

async function catalogChanged() {
  for (const listener of hooks.listeners) listener({ owner: "fixture" });
  await flush();
}

it("does not reopen a bound port while the first panel renderer is loading", async () => {
  const input = request("project");
  let finish!: () => void;
  hooks.load.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () => resolve(ReadyPanel);
    }),
  );
  render(input);
  await flush();
  expect(hooks.load).toHaveBeenCalledOnce();
  await catalogChanged();
  render(input);
  await flush();
  await catalogChanged();
  render(input);
  await flush();
  finish();
  await flush();
  const tree = render(input);
  expect(hooks.open).toHaveBeenCalledOnce();
  expect(hooks.call).not.toHaveBeenCalledWith("token-1", "close", undefined);
  expect(nodes(tree).find((node) => node.props.active)?.props.entry.token).toBe(
    "token-1",
  );
});

it("keeps a pending open when an equivalent project resolver replaces the previous one", async () => {
  const input = request("project");
  let complete!: () => void;
  hooks.open.mockReturnValueOnce(
    new Promise((resolve) => {
      complete = () =>
        resolve({
          token: "pending",
          projectId: "project",
          slot: "panel",
          view,
        });
    }),
  );
  render(input);
  await flush();
  hooks.resolver = vi.fn(() => "project");
  render(input);
  await flush();
  complete();
  await flush();
  const tree = render(input);
  expect(hooks.open).toHaveBeenCalledOnce();
  expect(nodes(tree).find((node) => node.props.active)?.props.entry.token).toBe(
    "pending",
  );
});

it("reopens once when a removed contribution becomes available again", async () => {
  const input = request("project");
  render(input);
  await flush();
  render(input);
  hooks.catalog.mockClear();
  for (const listener of hooks.listeners) listener({ owner: "fixture", kind: "content" });
  await flush();
  expect(hooks.catalog).not.toHaveBeenCalled();
  hooks.catalog.mockResolvedValueOnce([]);
  await catalogChanged();
  expect(hooks.call).toHaveBeenCalledWith("token-1", "close", undefined);
  expect(nodes(render(input)).some((node) => node.props.entry)).toBe(false);
  await catalogChanged();
  render(input);
  await flush();
  const tree = render(input);
  expect(hooks.open).toHaveBeenCalledTimes(2);
  expect(nodes(tree).find((node) => node.props.active)?.props.entry.token).toBe(
    "token-2",
  );
});

it("opens a new lease when the owner remaps the same local scope to another project", async () => {
  const input = request("local-scope");
  hooks.resolver.mockImplementation(() => "project-a");
  render(input);
  await flush();
  render(input);
  expect(hooks.open).toHaveBeenCalledOnce();
  hooks.resolver = vi.fn(() => "project-b");
  render(input);
  await flush();
  const tree = render(input);
  expect(hooks.open.mock.calls.map(([sent]) => sent.projectId)).toEqual([
    "project-a",
    "project-b",
  ]);
  expect(hooks.call).toHaveBeenCalledWith("token-1", "suspend");
  const panels = nodes(tree).filter((node) => node.props.entry);
  expect(panels).toHaveLength(2);
  expect(panels.find((node) => node.props.active)?.props.entry).toMatchObject({
    token: "token-2",
    projectId: "project-b",
    sessionId: input.sessionId,
  });
  expect(hooks.load.mock.calls[1]!.slice(0, 3)).toEqual([
    input.id,
    "project-b",
    0,
  ]);
  render(input);
  await flush();
  expect(hooks.open).toHaveBeenCalledTimes(2);
});

it("cancels inactive panel reads locally, sends cleanup through the host, and preserves active provider failures", async () => {
  const input = request("project-a");
  render(input);
  await flush();
  const tree = render(input);
  const entry = nodes(tree).find((node) => node.props.entry)!.props.entry;
  const services = entry.rendererPlatform.services;
  entry.active = false;
  hooks.call.mockClear();
  await expect(services.next("channel")).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(hooks.call).not.toHaveBeenCalled();
  await services.close("channel");
  expect(hooks.call).toHaveBeenCalledWith("token-1", "services.close", {
    id: "channel",
  });
  entry.active = true;
  const failure = new Error("Actual provider failure");
  hooks.call.mockRejectedValueOnce(failure);
  await expect(services.next("new-channel")).rejects.toBe(failure);
  hooks.call.mockResolvedValueOnce({ done: false, value: "resumed" });
  await expect(services.next("new-channel")).resolves.toEqual({
    done: false,
    value: "resumed",
  });
});

it("waits for the current panel's portal commit after the Native lease and component have loaded", async () => {
  const input = request("project-a");
  render(input);
  expect(hooks.preparation.at(-1)).toEqual({ pending: true, error: undefined });
  await flush();
  const tree = render(input);
  const panel = nodes(tree).find((node) => node.props.entry)!;
  expect(panel.props.entry.renderer).toBe(ReadyPanel);
  expect(hooks.preparation.at(-1)).toEqual({ pending: true, error: undefined });
  panel.props.onCommit(panel.props.entry.key);
  expect(hooks.preparation.at(-1)).toEqual({
    pending: false,
    error: undefined,
  });
});

it("uses normalized scope for preparation identity and never accepts an old scope's commit", async () => {
  let input = request("independent");
  render(input);
  await flush();
  let tree = render(input);
  const previous = nodes(tree).find((node) => node.props.entry)!;
  previous.props.onCommit(previous.props.entry.key);
  render(input);
  expect(hooks.preparation.at(-1)!.pending).toBe(false);
  input = request("recent");
  render(input);
  await flush();
  expect(hooks.open).toHaveBeenCalledTimes(1);
  expect(hooks.preparation.at(-1)!.pending).toBe(false);

  input = request("project-b");
  render(input);
  await flush();
  tree = render(input);
  const current = nodes(tree).find(
    (node) => node.props.entry?.projectId === "project-b",
  )!;
  expect(hooks.preparation.at(-1)!.pending).toBe(true);
  previous.props.onCommit(previous.props.entry.key);
  render(input);
  expect(hooks.preparation.at(-1)!.pending).toBe(true);
  current.props.onCommit(current.props.entry.key);
  render(input);
  expect(hooks.preparation.at(-1)!.pending).toBe(false);
});

it.each(["en", "zh-CN"])(
  "keeps a real project failure actionable in %s without exposing raw IPC details and permits retry",
  async (locale) => {
    const input = request("missing-project", locale);
    const failure = new Error(
      "Error invoking remote method 'plugins:host-panel-open': ProjectError: Project missing-project not found",
    );
    hooks.open.mockRejectedValueOnce(failure);
    render(input);
    await flush();
    const tree = render(input);
    expect(hooks.open.mock.calls[0]![0].projectId).toBe("missing-project");
    expect(hooks.load).not.toHaveBeenCalled();
    const alert = nodes(tree).find((node) => node.props.role === "alert");
    expect(alert).toBeDefined();
    expect(text(alert)).toContain(
      locale === "en" ? "Retry or reopen" : "重试或重新打开",
    );
    expect(text(tree)).not.toMatch(
      /ProjectError|missing-project|plugins:host-panel-open|Error invoking remote method/,
    );
    expect(nodes(tree).some((node) => node.type === "details")).toBe(false);
    expect(console.warn).toHaveBeenCalledWith(
      "Plugin panel failed to open",
      expect.objectContaining({
        owner: "fixture",
        id: input.id,
        error: failure,
      }),
    );
    const retry = nodes(alert).find((node) => node.type === Button);
    expect(retry).toBeDefined();
    retry!.props.onClick();
    render(input);
    await flush();
    const recovered = render(input);
    expect(hooks.open).toHaveBeenCalledTimes(2);
    expect(hooks.open.mock.calls[1]![0].projectId).toBe("missing-project");
    expect(nodes(recovered).some((node) => node.props.entry)).toBe(true);
    expect(nodes(recovered).some((node) => node.props.role === "alert")).toBe(
      false,
    );
  },
);
