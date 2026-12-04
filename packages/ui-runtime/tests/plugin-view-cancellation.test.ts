import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../src/page-transition", () => ({ usePagePreparation: vi.fn() }));
import { RemoteHostError } from "@yomni/contracts";
const hooks = vi.hoisted(() => ({
  cursor: 0,
  values: [] as unknown[],
  effects: new Map<
    number,
    { deps: unknown[]; stop?: (() => void) | undefined }
  >(),
  pending: [] as (() => void)[],
  request: vi.fn(),
  command: vi.fn(),
  unmount: vi.fn(),
  platform: {} as object,
  scope: {
    projectId: "project",
    sessionId: "session",
    revisions: {},
    descriptors: [{ id: "fixture.view", owner: "fixture" }],
    resolveProjectId: (value: string | null | undefined) => value ?? undefined,
  },
}));
vi.mock("react", () => ({
  useRef(initial: unknown) {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = { current: initial };
    return hooks.values[index];
  },
  useState(initial: unknown) {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = initial;
    return [
      hooks.values[index],
      (value: unknown) => {
        hooks.values[index] =
          typeof value === "function" ? value(hooks.values[index]) : value;
      },
    ];
  },
  useEffect(run: () => (() => void) | undefined, deps: unknown[]) {
    const index = hooks.cursor++,
      previous = hooks.effects.get(index);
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
  },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "en" } }),
}));
vi.mock("@yomni/plugin-sdk/application-react-context", () => ({
  useApplicationPlatform: () => hooks.platform,
}));
vi.mock("../src/features/plugin-ui/PluginUiProvider", () => ({
  usePluginUi: () => hooks.scope,
}));
import { usePluginView } from "../src/features/plugin-ui/usePluginView";
function render() {
  hooks.cursor = 0;
  hooks.pending = [];
  const result = usePluginView("fixture.view");
  for (const effect of hooks.pending) effect();
  return result;
}
const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};
beforeEach(() => {
  hooks.values = [];
  hooks.effects.clear();
  hooks.request.mockReset();
  hooks.command.mockReset();
  hooks.unmount.mockReset().mockResolvedValue(undefined);
  hooks.platform = {
    ui: {
      uiRequest: hooks.request,
      uiCommand: hooks.command,
      uiUnmount: hooks.unmount,
    },
  };
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  for (const effect of hooks.effects.values()) effect.stop?.();
  hooks.effects.clear();
  vi.restoreAllMocks();
});

it.each([
  new RemoteHostError("CANCELLED", "plugin-service", "Owner stopped", false),
  new DOMException("View closed", "AbortError"),
])(
  "does not publish cancellation as a panel error or warning: $name",
  async (reason) => {
    hooks.request.mockRejectedValue(reason);
    render();
    await flush();
    expect(render()).toMatchObject({ error: "", view: null });
    expect(console.warn).not.toHaveBeenCalled();
  },
);

it.each(["CONFLICT", "UNAVAILABLE"])(
  "keeps active provider %s errors visible and logged",
  async (code) => {
    const reason = new RemoteHostError(
      code,
      "fixture",
      "Actual provider failure",
      true,
    );
    hooks.request.mockRejectedValue(reason);
    render();
    await flush();
    expect(render().error).toContain("Actual provider failure");
    expect(console.warn).toHaveBeenCalledWith(
      "Plugin panel request failed",
      reason,
    );
  },
);

it("finishes cancelled panel actions and commands without creating a failure state", async () => {
  const view = { title: "View", children: [] };
  hooks.request.mockResolvedValueOnce(view);
  render();
  await flush();
  const reason = new RemoteHostError(
    "CANCELLED",
    "plugin-service",
    "Owner stopped",
    false,
  );
  hooks.request.mockRejectedValueOnce(reason);
  expect(await render().act("refresh")).toBe(false);
  expect(render()).toMatchObject({ error: "", busy: false, view });
  hooks.command.mockRejectedValueOnce(reason);
  expect(await render().executeCommand("fixture.command", {})).toBe(false);
  expect(render()).toMatchObject({ error: "", busy: false, view });
  expect(console.warn).not.toHaveBeenCalled();
});
