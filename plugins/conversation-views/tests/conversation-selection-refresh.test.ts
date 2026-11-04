import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Conversation, SessionId } from "@anypal/contracts";

const state = vi.hoisted(() => ({
  cursor: 0,
  slots: [] as any[],
  effects: [] as (() => void)[],
  create: vi.fn(),
  get: vi.fn(),
  list: vi.fn(),
  start: vi.fn(),
}));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useState(initial: unknown) {
    const index = state.cursor++;
    if (!(index in state.slots))
      state.slots[index] = typeof initial === "function" ? initial() : initial;
    return [
      state.slots[index],
      (next: unknown) => {
        state.slots[index] =
          typeof next === "function" ? next(state.slots[index]) : next;
      },
    ];
  },
  useRef(initial: unknown) {
    const index = state.cursor++;
    return (state.slots[index] ??= { current: initial });
  },
  useCallback(callback: unknown, deps: unknown[]) {
    const index = state.cursor++;
    const previous = state.slots[index];
    if (
      !previous ||
      deps.some((value, i) => !Object.is(value, previous.deps[i]))
    )
      state.slots[index] = { callback, deps };
    return state.slots[index].callback;
  },
  useEffect(effect: () => (() => void) | void, deps: unknown[]) {
    const index = state.cursor++;
    const previous = state.slots[index];
    if (
      !previous ||
      deps.some((value, i) => !Object.is(value, previous.deps[i]))
    ) {
      const entry = { deps, cleanup: undefined as (() => void) | undefined };
      state.slots[index] = entry;
      state.effects.push(() => {
        previous?.cleanup?.();
        entry.cleanup = effect() || undefined;
      });
    }
  },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@anypal/plugin-sdk/application-react-context", () => ({ useApplicationPlatform: () => ({}) }));
vi.mock("../ui/app/conversation-api", () => ({
  conversationApi: { create: state.create, get: state.get, list: state.list },
}));
vi.mock("../ui/app/run-api", () => ({ runApi: { start: state.start } }));
vi.mock("../ui/app/timing", () => ({ recordWorkbenchTiming: async () => {} }));
vi.mock("@anypal/plugin-sdk/application-clients", async original => ({
  ...await original<typeof import("@anypal/plugin-sdk/application-clients")>(),
  scopedComposer: () => ({ list: async () => [] }),
  useApplicationServices: () => ({ conversations: { onChanged: () => () => {} } }),
}));
vi.mock("@anypal/plugin-sdk/composer-ui", async original => ({
  ...await original<typeof import("@anypal/plugin-sdk/composer-ui")>(),
  // This selection race test consumes only the public draft projection.
  useComposerDrafts: () => ({ moveNewComposerDraft() {}, removeComposerDraft() {}, resetNewComposerDraft() {}, readComposerDraft: () => ({ input: "", attachments: [] }) }),
}));
import { useConversations } from "../ui/features/chat/useConversations";

const row = (id: string) =>
  ({
    id,
    title: id,
    messages: [],
    createdAt: "2026-10-30",
    updatedAt: "2026-10-30",
  }) as unknown as Conversation;
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const render = (key = "mode-b") => {
  state.cursor = 0;
  state.effects = [];
  const value = useConversations("independent", undefined, { key }, "account");
  for (const effect of state.effects) effect();
  return value;
};
beforeEach(() => {
  state.slots = [];
  state.create.mockReset().mockResolvedValue(row("created"));
  state.start.mockReset().mockResolvedValue({ runId: "run" });
  state.get.mockReset().mockImplementation(async (id: string) => row(id));
  state.list.mockReset().mockResolvedValue([]);
  vi.stubGlobal("localStorage", {
    getItem: vi.fn(() => null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  });
  vi.stubGlobal("window", {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
});
afterEach(() => {
  for (const slot of state.slots) slot?.cleanup?.();
  vi.unstubAllGlobals();
});

it.each([false, true])(
  "does not let a refresh of the previous conversation overwrite a completed selection (deleted=%s)",
  async (deleted) => {
    let hook = render();
    await hook.refresh();
    await hook.select("old" as SessionId);
    hook = render();
    const selected = deferred<Conversation | null>();
    const refreshed = deferred<Conversation | null>();
    state.get.mockImplementation((id: string) =>
      id === "new" ? selected.promise : refreshed.promise,
    );
    const selecting = hook.select("new" as SessionId);
    const refreshing = hook.refresh();
    await Promise.resolve();
    await Promise.resolve();
    expect(state.get).toHaveBeenLastCalledWith("old");
    selected.resolve(row("new"));
    await selecting;
    expect(render().active?.id).toBe("new");
    refreshed.resolve(deleted ? null : row("old"));
    await refreshing;
    expect(render().active?.id).toBe("new");
  },
);

it("does not restore saved history after an explicit selection in the new context", async () => {
  let hook = render("mode-a");
  await hook.refresh();
  const restored = deferred<Conversation | null>();
  vi.mocked(localStorage.getItem).mockReturnValue("saved");
  state.get.mockImplementation((id: string) =>
    id === "saved" ? restored.promise : Promise.resolve(row(id)),
  );
  hook = render("mode-b");
  await hook.select("target" as SessionId);
  restored.resolve(row("saved"));
  await Promise.resolve();
  expect(render("mode-b").active?.id).toBe("target");
});

it("marks the conversation created by the first send for panel adoption", async () => {
  let hook = render();
  await hook.refresh();
  await hook.send(
    "first message",
    { profileId: "profile", model: "model", reasoningEffort: "none" },
  );
  hook = render();
  expect(hook.active?.id).toBe("created");
  expect(hook.adoptedDraftSessionId).toBe("created");

  await hook.select("history" as SessionId);
  expect(render().adoptedDraftSessionId).toBeUndefined();
});
