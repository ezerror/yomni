import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../src/page-transition", () => ({ usePagePreparation: vi.fn(), usePageVisibility: () => hooks.visible }));
import { usePagePreparation } from "../src/page-transition";
import { RemoteHostError } from "@yomni/contracts";
const hooks = vi.hoisted(() => ({
  cursor: 0,
  visible: true,
  values: [] as unknown[],
  effects: new Map<
    number,
    { deps: unknown[]; stop?: (() => void) | undefined }
  >(),
  pending: [] as (() => void)[],
  record: vi.fn(),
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
function runEffect(run: () => (() => void) | undefined, deps: unknown[]) {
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
  }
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
  useEffect: runEffect,
  useLayoutEffect: runEffect,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "en" }, t: (_key: string, fallback: string) => fallback }),
}));
vi.mock("@yomni/plugin-sdk/application-clients", () => ({
  useApplicationServices: () => ({ diagnostics: { record: hooks.record } }),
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
  hooks.visible = true;
  hooks.scope.sessionId = "session";
  hooks.values = [];
  hooks.effects.clear();
  hooks.record.mockReset().mockResolvedValue(undefined);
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
      expect.objectContaining({ operation: "plugin.view.read", code }),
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
  expect(hooks.record).not.toHaveBeenCalled();
  expect(console.warn).not.toHaveBeenCalled();
});

it("ends preparation silently for a removed conversation even across a bundle boundary", async () => {
  hooks.request.mockRejectedValue({
    name: "RemoteHostError", code: "NOT_FOUND", source: "conversation-workspace",
    message: "Conversation removed", retryable: false,
  });
  render();
  await flush();
  expect(render()).toMatchObject({ error: "", view: null, busy: false });
  expect(usePagePreparation).toHaveBeenLastCalledWith(false);
  expect(hooks.record).not.toHaveBeenCalled();
  expect(console.warn).not.toHaveBeenCalled();
});

it("does not hide a provider's missing resource in a valid conversation", async () => {
  hooks.request.mockRejectedValue(new RemoteHostError("NOT_FOUND", "fixture", "Select the file again.", false));
  render();
  await flush();
  expect(render().error).toBe("Select the file again.");
  expect(console.warn).toHaveBeenCalledOnce();
});

it.each(["read", "act", "command"])("keeps raw IPC details out of a %s error", async kind => {
  const cause = new Error("Error invoking remote method 'plugins:ui-request': private directory");
  if (kind === "read") hooks.request.mockRejectedValueOnce(cause);
  else hooks.request.mockResolvedValueOnce({ children: [] });
  render();
  await flush();
  if (kind === "act") {
    hooks.request.mockRejectedValueOnce(cause);
    expect(await render().act("refresh")).toBe(false);
  }
  if (kind === "command") {
    hooks.command.mockRejectedValueOnce(cause);
    expect(await render().executeCommand("retry", {})).toBe(false);
  }
  const error = render().error;
  expect(error).toMatch(/try again|reopen/i);
  expect(error).not.toMatch(/plugins:ui-request|private|IPC|RemoteHostError/);
  expect(hooks.record).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ operation: "plugin.view." + kind + ".ipc", code: "Error" }), "session",
  );
  expect(JSON.stringify(hooks.record.mock.calls[0][0])).not.toMatch(/plugins:ui-request|private|directory|session|fixture/);
  expect(console.warn).not.toHaveBeenCalledWith(expect.anything(), cause);
});

it("does not show a deleted conversation's view or command state on the first draw of the next one", async () => {
  hooks.request.mockResolvedValueOnce({ title: "Old", children: [] });
  render();
  await flush();
  const old = render();
  expect(old.view?.title).toBe("Old");
  let fail!: (e: unknown) => void;
  hooks.command.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
  const previous = old.executeCommand("edit", {});
  expect(render().busy).toBe(true);
  hooks.scope.sessionId = "other";
  hooks.request.mockResolvedValueOnce({ title: "New", children: [] });
  expect(render()).toMatchObject({ view: null, error: "", busy: false });
  await flush();
  let done!: () => void;
  hooks.command.mockReturnValueOnce(new Promise<void>(resolve => { done = resolve; }));
  const current = render().executeCommand("edit", {});
  expect(hooks.command).toHaveBeenCalledTimes(2);
  fail(new Error("Late error"));
  expect(await previous).toBe(false);
  expect(hooks.record).not.toHaveBeenCalled();
  expect(render()).toMatchObject({ view: { title: "New" }, error: "", busy: true });
  done();
  expect(await current).toBe(true);
});

it("does not carry a failed request into another conversation while its view is loading", async () => {
  hooks.request.mockRejectedValueOnce(new Error("Fixture failure"));
  render();
  await flush();
  expect(render().error).not.toBe("");
  hooks.scope.sessionId = "other";
  hooks.request.mockResolvedValueOnce({ children: [] });
  expect(render().error).toBe("");
  await flush();
  expect(render().view).toEqual({ children: [] });
});

it("records one scoped audio failure per retry and never blocks an explicit reload", async () => {
  const descriptors = hooks.scope.descriptors;
  hooks.scope.descriptors = [{ ...descriptors[0]!, ...{ audioInput: { contributionId: "voice" } } }];
  try {
    const failure = Object.assign(new Error("private folder"), { code: "EACCES", syscall: "open" });
    hooks.request.mockRejectedValue(failure);
    hooks.record.mockRejectedValue(new Error("Service unavailable"));
    render();
    await flush();
    expect(hooks.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      level: "warn", operation: "plugin.view.audio.read", code: "EACCES", syscall: "open",
    }), "session");
    hooks.scope.revisions = { fixture: 1 };
    render();
    await flush();
    expect(hooks.request).toHaveBeenCalledTimes(2);
    expect(hooks.record).toHaveBeenCalledOnce();
    render().retry();
    render();
    await flush();
    expect(hooks.record).toHaveBeenCalledTimes(2);
    hooks.request.mockResolvedValue({ children: [] });
    render().retry();
    render();
    await flush();
    expect(render()).toMatchObject({ error: "", view: { children: [] } });
    hooks.request.mockRejectedValue(failure);
    hooks.scope.revisions = { fixture: 2 };
    render();
    await flush();
    expect(hooks.record).toHaveBeenCalledTimes(3);
  } finally {
    hooks.scope.revisions = {};
    hooks.scope.descriptors = descriptors;
  }
});

it("keeps an in-flight view on unrelated directory changes and reads the owner revision", async () => {
  const original = hooks.scope.descriptors;
  try {
    const view = { title: "First", children: [] };
    hooks.request.mockResolvedValue(view);
    render();
    hooks.scope.descriptors = original.map(item => ({ ...item }));
    hooks.scope.revisions = { unrelated: 1 };
    render();
    await flush();
    expect(render().view).toBe(view);
    expect(hooks.request).toHaveBeenCalledOnce();
    hooks.scope.revisions = { fixture: 1 };
    render();
    await flush();
    expect(hooks.request).toHaveBeenCalledTimes(2);
    hooks.scope.descriptors = [];
    render();
    expect(render().view).toBeNull();
    expect(hooks.unmount).toHaveBeenCalledOnce();
  } finally {
    hooks.scope.descriptors = original;
    hooks.scope.revisions = {};
  }
});

it("prepares parked live controls once and refreshes on return without losing their binding", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  try {
    const view = { title: "Live", children: [], live: true };
    hooks.request.mockResolvedValue(view);
    hooks.visible = false;
    render();
    await flush();
    expect(render().view).toBe(view);
    vi.advanceTimersByTime(3000);
    render();
    expect(hooks.request).toHaveBeenCalledOnce();

    hooks.visible = true;
    render();
    vi.advanceTimersByTime(1);
    render();
    await flush();
    expect(hooks.request).toHaveBeenCalledTimes(2);
    expect(hooks.request.mock.calls[1]![0].mountId).toEqual(hooks.request.mock.calls[0]![0].mountId);

    hooks.visible = false;
    render();
    vi.advanceTimersByTime(100);
    hooks.visible = true;
    render();
    vi.advanceTimersByTime(600);
    render();
    expect(hooks.request).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(60);
    render();
    expect(hooks.request).toHaveBeenCalledTimes(3);
    expect(hooks.unmount).not.toHaveBeenCalled();
  } finally {
    for (const effect of hooks.effects.values()) effect.stop?.();
    hooks.effects.clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
