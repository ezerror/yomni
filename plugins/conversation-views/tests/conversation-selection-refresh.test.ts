import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Conversation, SessionId } from "@yomni/contracts";
import {
  getComposerDraftController, publishComposerDraftController, type ComposerDraftController,
} from "@yomni/plugin-sdk/composer-ui";

const state = vi.hoisted(() => ({
  failure: vi.fn(),
  cursor: 0,
  slots: [] as any[],
  effects: [] as (() => void)[],
  create: vi.fn(),
  remove: vi.fn(),
  get: vi.fn(),
  list: vi.fn(),
  catalog: vi.fn(),
  start: vi.fn(),
  changes: new Set<(change: { sessionId: SessionId; projectId?: string; deleted?: boolean }) => void>(),
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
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
  useMemo(factory: () => unknown, deps: unknown[]) {
    const index = state.cursor++;
    const previous = state.slots[index];
    if (!previous || deps.some((value, i) => !Object.is(value, previous.deps[i])))
      state.slots[index] = { value: factory(), deps };
    return state.slots[index].value;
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
  useLayoutEffect(effect: () => (() => void) | void, deps: unknown[]) {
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
vi.mock("@yomni/plugin-sdk/application-react-context", () => ({
  useApplicationPlatform: () => ({}),
}));
vi.mock("../ui/app/conversation-api", () => ({
  conversationApi: { delete: state.remove, create: state.create, get: state.get, list: state.list, catalog: state.catalog },
}));
vi.mock("../ui/app/run-api", () => ({ runApi: { start: state.start } }));
vi.mock("../ui/app/timing", () => ({ recordWorkbenchTiming: async () => {} }));
vi.mock("@yomni/plugin-sdk/application-clients", async (original) => ({
  ...(await original<typeof import("@yomni/plugin-sdk/application-clients")>()),
  scopedComposer: () => ({ list: async () => [] }),
  useApplicationServices: () => ({
    diagnostics: { failure: state.failure },
    conversations: {
      onChanged(listener: (change: { sessionId: SessionId }) => void) {
        state.changes.add(listener);
        return () => state.changes.delete(listener);
      },
    },
  }),
}));
vi.mock("@yomni/plugin-sdk/composer-ui", async (original) => ({
  ...(await original<typeof import("@yomni/plugin-sdk/composer-ui")>()),
  // This selection race test consumes only the public draft projection.
  useComposerDrafts: (key: string) => getComposerDraftController(key) ?? ({
    moveNewComposerDraft() {},
    removeComposerDraft() {},
    resetNewComposerDraft() {},
    readComposerDraft: () => ({ input: "", attachments: [] }),
  }),
}));
vi.mock("../ui/features/chat/deferred-chat-content", () => ({
  prepareConversationMessages: async () => {},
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
const render = (
  key: string | null = "mode-b",
  createConversation?: () => Promise<string>,
  projectId = "independent",
  prepare?: (id: SessionId) => Promise<boolean> | undefined,
  scopes?: readonly string[],
  routedSessionId?: string,
) => {
  state.cursor = 0;
  state.effects = [];
  const value = useConversations(
    projectId,
    scopes,
    key === null ? undefined : { key, createConversation },
    "account",
    prepare,
    routedSessionId,
  );
  for (const effect of state.effects) effect();
  return value;
};
beforeEach(() => {
  state.slots = [];
  state.failure.mockClear();
  state.create.mockReset().mockResolvedValue(row("created"));
  state.remove.mockReset().mockResolvedValue(undefined);
  state.start.mockReset().mockResolvedValue({ runId: "run" });
  state.get.mockReset().mockImplementation(async (id: string) => row(id));
  state.list.mockReset().mockResolvedValue([]);
  state.catalog.mockReset().mockResolvedValue([]);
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
  state.changes.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const projects = ["a", "b", "independent"];
const workspace = () => render("mode", undefined, "a", undefined, projects);
function notify(id: string, projectId?: string, deleted = false) {
  for (const listener of state.changes)
    listener({ sessionId: id as SessionId, projectId, deleted });
}

it("loads the workspace once and refreshes only the changed project, preserving order and unrelated rows", async () => {
  vi.useFakeTimers();
  const a = { ...row("one"), projectId: "a" };
  const b = { ...row("two"), projectId: "b" };
  state.catalog.mockResolvedValue([
    row("local"), b, { ...row("other"), projectId: "outside" },
    { ...a, id: "delegated", delegationSource: {} }, a,
  ]);
  await workspace().refresh();
  const ids = () => workspace().items.map((item) => item.id);
  expect(ids()).toEqual(["one", "two", "local"]);
  expect(state.catalog).toHaveBeenCalledOnce();
  expect(state.list).not.toHaveBeenCalled();
  state.list.mockResolvedValue([{ ...row("new"), projectId: "b" }, b]);
  for (let i = 0; i < 50; i++) notify("new", "b");
  await vi.advanceTimersByTimeAsync(100);
  expect(state.list.mock.calls).toEqual([["b"]]);
  expect(ids()).toEqual(["one", "new", "two", "local"]);
  expect(workspace().items[0]).toBe(a);
  state.list.mockResolvedValue([]);
  notify("local", undefined, true);
  expect(ids()).toEqual(["one", "new", "two"]);
  await vi.advanceTimersByTimeAsync(100);
  expect(state.list).toHaveBeenLastCalledWith("independent");
  expect(ids()).toEqual(["one", "new", "two"]);
  expect(state.catalog).toHaveBeenCalledOnce();
});

it("rebuilds after moves, multiple changed projects and a failed incremental read", async () => {
  vi.useFakeTimers();
  const a = { ...row("one"), projectId: "a" };
  const b = { ...a, projectId: "b" };
  state.catalog.mockResolvedValue([a]);
  await workspace().refresh();
  state.catalog.mockResolvedValue([b]);
  notify("one", "b");
  await vi.advanceTimersByTimeAsync(100);
  expect(workspace().items).toEqual([b]);
  notify("one", "b");
  notify("new", "a");
  await vi.advanceTimersByTimeAsync(100);
  expect(state.catalog).toHaveBeenCalledTimes(3);
  state.list.mockRejectedValue(new Error("unavailable"));
  notify("one", "b");
  await vi.advanceTimersByTimeAsync(260);
  expect(workspace().error).toBe("conversation.refreshFailed");
  expect(workspace().items).toEqual([b]);
  state.catalog.mockResolvedValue([a]);
  notify("other", "a");
  await vi.advanceTimersByTimeAsync(100);
  expect(state.catalog).toHaveBeenCalledTimes(4);
  expect(workspace().items).toEqual([a]);
  expect(workspace().error).toBe("");
});

it("preserves a full refresh queued between two project notifications", async () => {
  vi.useFakeTimers();
  await workspace().refresh();
  const slow = deferred<Conversation[]>();
  state.list.mockReturnValueOnce(slow.promise);
  notify("one", "a");
  await vi.advanceTimersByTimeAsync(100);
  const full = workspace().refresh();
  notify("two", "b");
  await vi.advanceTimersByTimeAsync(100);
  state.catalog.mockResolvedValue([row("final")]);
  slow.resolve([]);
  await full;
  expect(state.catalog).toHaveBeenCalledTimes(2);
  expect(workspace().items[0]?.id).toBe("final");
});

it("keeps the outgoing project isolated and skips restoration when a route supplies the next selection", async () => {
  const outgoing = render(null, undefined, "a");
  const source = { ...row("source"), projectId: "a" };
  const target = { ...row("target"), projectId: "b" };
  await outgoing.select(source.id, undefined, false, source);
  vi.mocked(localStorage.getItem).mockReturnValue("previous-in-b");
  const incoming = render(null, undefined, "b", undefined, undefined, target.id);
  expect(incoming.active).toBeNull();
  await incoming.select(target.id, undefined, false, target);
  expect(state.get).not.toHaveBeenCalled();
  expect(outgoing.view.getSnapshot().active?.id).toBe(source.id);
  expect(render(null, undefined, "b").active?.id).toBe(target.id);
});

it("uses the conversation already loaded for routing when selecting it", async () => {
  const hook = render();
  const projected = row("from-route");
  expect(await hook.select(projected.id, undefined, false, projected)).toBe(true);
  expect(state.get).not.toHaveBeenCalled();
  expect(render().active?.id).toBe(projected.id);
});

it("reuses a settled open tab until the catalog invalidates its transcript", async () => {
  const first = { ...row("first"), recordRevision: 1 };
  const second = { ...row("second"), recordRevision: 1 };
  state.list.mockResolvedValue([first, second]);
  state.get.mockImplementation(async (id) => id === first.id ? first : second);
  await render().refresh();
  await render().select(first.id);
  await render().select(second.id);
  state.get.mockClear();

  const hook = render();
  const changes = vi.fn();
  const stop = hook.view.subscribeScoped(changes);
  await hook.select(first.id, undefined, false, undefined, true);
  expect(hook.view.getSnapshot().active?.id).toBe(first.id);
  expect(state.get).not.toHaveBeenCalled();
  expect(changes).toHaveBeenCalledTimes(1);
  stop();
  await render().select(second.id, undefined, false, undefined, true);
  for (const listener of state.changes) listener({ sessionId: first.id });
  state.get.mockResolvedValueOnce({ ...first, recordRevision: 2 });

  await render().select(first.id, undefined, false, undefined, true);
  expect(state.get).toHaveBeenCalledOnce();
  expect(render().active?.recordRevision).toBe(2);
});

it("starts the scoped editor while history is loading and only reveals the settled pair", async () => {
  const first = { ...row("first"), recordRevision: 1 };
  const next = { ...row("next"), recordRevision: 1 };
  state.list.mockResolvedValue([first, next]);
  state.get.mockResolvedValueOnce(first);
  await render().refresh();
  await render().select(first.id);
  const { view, select } = render();
  const detach = view.attachSurface();
  const pending = deferred<Conversation>();
  state.get.mockReturnValueOnce(pending.promise);
  const selection = select(next.id, undefined, false, undefined, true);
  expect(view.getOpeningEditor()).toBe(next.id);
  expect(view.getStage()).toBeUndefined();
  expect(view.getSnapshot().active?.id).toBe(first.id);

  const opened = deferred<Conversation>();
  const stop = view.subscribeStage(() => {
    const target = view.getStage()?.active;
    if (target) opened.resolve(target);
  });
  pending.resolve(next);
  const staged = await opened.promise;
  expect(view.getOpeningEditor()).toBeUndefined();
  expect(view.getSnapshot().active?.id).toBe(first.id);
  view.settleChat(staged);
  expect(await selection).toBe(true);
  expect(view.getSnapshot().active?.id).toBe(next.id);
  stop();
  detach();
});

it("prefetches history without mounting the tab and reuses it during selected-tab preparation", async () => {
  const first = { ...row("first"), recordRevision: 1 };
  const next = { ...row("next"), recordRevision: 1 };
  state.list.mockResolvedValue([first, next]);
  state.get.mockImplementation(async (id) => id === first.id ? first : next);
  await render().refresh();
  await render().select(first.id);

  const { view, prefetchOpenTab, select } = render();
  const detach = view.attachSurface();
  const initial = view.getSnapshot().active!;
  view.settleChat(initial);
  const opened = deferred<Conversation>();
  const stop = view.subscribeStage(() => {
    if (view.getStage()?.active) opened.resolve(view.getStage()!.active!);
  });
  const signal = new AbortController();
  await prefetchOpenTab(next.id, signal.signal);
  expect(view.getStage()).toBeUndefined();
  expect(view.getSnapshot().active).toBe(initial);
  state.get.mockClear();

  const selection = select(next.id, undefined, false, undefined, true);
  const staged = await opened.promise;
  expect(staged.id).toBe(next.id);
  expect(view.getSnapshot().active).toBe(initial);
  view.settleChat(staged);
  expect(await selection).toBe(true);
  expect(view.getSnapshot().active).toBe(staged);
  expect(state.get).not.toHaveBeenCalled();
  signal.abort();
  stop();
  detach();
});

it("keeps the blank draft editor mounted during a cold staged selection", async () => {
  const { view, select } = render();
  const detach = view.attachSurface();
  const opened = deferred<Conversation>();
  const stop = view.subscribeStage(() => {
    const target = view.getStage()?.active;
    if (target) opened.resolve(target);
  });
  const selection = select("target" as SessionId, undefined, false, undefined, true);
  const target = await opened.promise;
  expect(render().restoring).toBe(false);
  expect(view.getSnapshot().active).toBeNull();
  view.settleChat(target);
  expect(await selection).toBe(true);
  expect(view.getSnapshot().active).toBe(target);
  stop();
  detach();
});

it("keeps the displayed conversation until the new editor is prepared", async () => {
  const pending = deferred<boolean>();
  const prepare = (id: SessionId) => id === "target" ? pending.promise : undefined;
  const current = () => render("mode-b", undefined, "independent", prepare);
  await current().select("old" as SessionId);
  const selection = current().select("target" as SessionId);
  expect(current().active?.id).toBe("old");
  pending.resolve(true);
  expect(await selection).toBe(true);
  expect(current().active?.id).toBe("target");
});

it("cancels a pending switch when the current conversation is explicitly reselected", async () => {
  const pending = deferred<boolean>();
  const prepare = (id: SessionId) => id === "target" ? pending.promise : undefined;
  const current = () => render("mode-b", undefined, "independent", prepare);
  await current().select("old" as SessionId);
  const selection = current().select("target" as SessionId);
  await current().select("old" as SessionId);
  pending.resolve(true);
  expect(await selection).toBe(false);
  expect(current().active?.id).toBe("old");
});

it("refreshes the list for a background save without reading the active history", async () => {
  vi.useFakeTimers();
  const hook = render();
  const active = row("active");
  await hook.refresh();
  await hook.select(active.id);
  state.get.mockClear();
  state.list.mockClear();

  for (const notify of state.changes) notify({ sessionId: "background" as SessionId });
  await vi.advanceTimersByTimeAsync(100);
  expect(state.list).toHaveBeenCalledTimes(1);
  expect(state.get).not.toHaveBeenCalled();

  for (const notify of state.changes) notify({ sessionId: active.id });
  await vi.advanceTimersByTimeAsync(100);
  expect(state.get).toHaveBeenCalledOnce();
  expect(state.get).toHaveBeenCalledWith(active.id);
});

it("starts a first turn on the same draft reserved for its environment controls", async () => {
  const hook = render("project-mode", undefined, "project-a");
  const draft = deferred<Conversation>();
  state.create.mockReturnValue(draft.promise);
  const environment = hook.prepareEnvironmentSession();
  const anotherMount = hook.prepareEnvironmentSession();
  const send = hook.send("first message", {
    profileId: "fixture",
    model: "fixture",
    reasoningEffort: "none",
  });
  expect(hook.active).toBeNull();
  draft.resolve({ ...row("reserved"), projectId: "project-a" });
  expect(await environment).toBe("reserved");
  expect(await anotherMount).toBe("reserved");
  expect(await send).toEqual({ sessionId: "reserved", runId: "run" });
  expect(state.create).toHaveBeenCalledTimes(1);
  expect(state.start).toHaveBeenCalledWith(
    expect.objectContaining({ projectId: "project-a", sessionId: "reserved" }),
    undefined,
  );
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
  await hook.send("first message", {
    profileId: "profile",
    model: "model",
    reasoningEffort: "none",
  });
  hook = render();
  expect(hook.active?.id).toBe("created");
  expect(hook.adoptedDraftSessionId).toBe("created");

  await hook.select("history" as SessionId);
  expect(render().adoptedDraftSessionId).toBeUndefined();
});

it("restores cached history before paint and never saves the outgoing chat into the incoming scope", async () => {
  const storage = new Map<string, string>();
  vi.mocked(localStorage.getItem).mockImplementation(
    (key) => storage.get(key) ?? null,
  );
  vi.mocked(localStorage.setItem).mockImplementation((key, value) => {
    storage.set(key, value);
  });
  const history = (id: string) =>
    ({
      ...row(id),
      messages: [{ id: id + "-message", role: "user", content: id }],
    }) as Conversation;
  state.get.mockImplementation(async (id) => history(id));
  let hook = render("coding");
  await hook.select("coding-chat" as SessionId);
  render("coding");
  render("assistant");
  expect(
    storage.has(
      'yomni:last-mode-conversation:["account","assistant","independent"]',
    ),
  ).toBe(false);
  hook = render("assistant");
  await hook.select("assistant-chat" as SessionId);
  render("assistant");
  const refresh = deferred<Conversation | null>();
  state.get.mockImplementation(() => refresh.promise);
  render("coding");
  hook = render("coding");
  expect(hook.active?.id).toBe("coding-chat");
  expect(hook.restoring).toBe(false);
  expect(
    storage.get(
      'yomni:last-mode-conversation:["account","coding","independent"]',
    ),
  ).toBe("coding-chat");
  refresh.resolve(history("coding-chat"));
  await Promise.resolve();
});

it("keeps an uncached saved selection pending and cancels it for an explicit new draft", async () => {
  const pending = deferred<Conversation | null>();
  vi.mocked(localStorage.getItem).mockReturnValue("saved-chat");
  state.get.mockImplementation(() => pending.promise);
  render();
  let hook = render();
  expect(hook.restoring).toBe(true);
  expect(hook.active).toBeNull();
  hook.newDraft();
  pending.resolve(row("saved-chat"));
  await Promise.resolve();
  hook = render();
  expect(hook.restoring).toBe(false);
  expect(hook.active).toBeNull();
});

it("waits for saved history before allocating a session for a panel", async () => {
  const pending = deferred<Conversation | null>();
  vi.mocked(localStorage.getItem).mockReturnValue("saved-chat");
  state.get.mockImplementation(() => pending.promise);
  render();
  const hook = render();
  const ensured = hook.ensureSession();
  expect(state.create).not.toHaveBeenCalled();
  pending.resolve(row("saved-chat"));
  await ensured;
  expect(render().active?.id).toBe("saved-chat");
  expect(state.create).not.toHaveBeenCalled();
});

it("does not send into a new draft after the pending restored selection was cancelled", async () => {
  const pending = deferred<Conversation | null>();
  vi.mocked(localStorage.getItem).mockReturnValue("saved-chat");
  state.get.mockImplementation(() => pending.promise);
  render();
  const hook = render();
  const sent = hook.send("queued", {
    profileId: "profile",
    model: "model",
    reasoningEffort: "none",
  });
  const rejected = expect(sent).rejects.toThrow("conversation.refreshFailed");
  hook.newDraft();
  pending.resolve(row("saved-chat"));
  await rejected;
  expect(state.create).not.toHaveBeenCalled();
  expect(state.start).not.toHaveBeenCalled();
});

it("retains a newly selected empty conversation rather than reopening the last persisted history", async () => {
  vi.mocked(localStorage.getItem).mockImplementation((key) =>
    key.includes('"mode-a"') ? "old-history" : null,
  );
  let hook = render("mode-a");
  await hook.select("old-history" as SessionId);
  hook = render("mode-a");
  await hook.select("new-empty" as SessionId);
  render("mode-a");
  render("mode-b");
  render("mode-b");
  render("mode-a");
  expect(render("mode-a").active?.id).toBe("new-empty");
});

it("keeps mode drafts local and materializes the correct owner only on first send", async () => {
  const createConversation = vi.fn(async () => "owned-chat");
  let hook = render("assistant", createConversation);
  await hook.refresh();
  hook.newDraft();
  hook.newDraft();
  expect(createConversation).not.toHaveBeenCalled();
  expect(state.create).not.toHaveBeenCalled();
  hook = render("assistant", createConversation);
  await hook.send("first message", {
    profileId: "profile",
    model: "model",
    reasoningEffort: "none",
  });
  expect(createConversation).toHaveBeenCalledTimes(1);
  expect(state.create).not.toHaveBeenCalled();
  expect(state.start.mock.calls[0][0].sessionId).toBe("owned-chat");
  hook = render("assistant", createConversation);
  expect(hook.active?.id).toBe("owned-chat");
  await hook.send("second message", {
    profileId: "profile",
    model: "model",
    reasoningEffort: "none",
  });
  expect(createConversation).toHaveBeenCalledTimes(1);
});

const model = {
  profileId: "fixture",
  model: "fixture",
  reasoningEffort: "none" as const,
};
it("keeps a follow-up receipt and updated transcript even when catalog reads fail", async () => {
  await render().refresh();
  await render().select(row("chat").id);
  state.list.mockRejectedValue(new Error("catalog offline"));
  state.get.mockResolvedValue({ ...row("chat"), title: "updated" });
  const receipt = await render().send("follow-up", model);
  expect(receipt.runId).toBe("run");
  expect(render().active?.title).toBe("updated");
  expect(render().error).toBe("conversation.refreshFailed");
  expect(state.failure).toHaveBeenCalledWith(
    "conversation.list",
    expect.any(Error),
    2,
  );
  state.list.mockResolvedValue([]);
  await render().retryRefresh();
  expect(render().error).toBe("");
  expect(state.start).toHaveBeenCalledOnce();
});
it("retries only the failed read after submitting a follow-up", async () => {
  await render().refresh();
  await render().select(row("chat").id);
  state.list.mockClear();
  state.get.mockClear().mockRejectedValueOnce(new Error("busy"));
  await render().send("follow-up", model);
  expect(state.start).toHaveBeenCalledOnce();
  expect(state.list).toHaveBeenCalledOnce();
  expect(state.get).toHaveBeenCalledTimes(2);
  expect(render().error).toBe("");
});
it("keeps the visible chat on a failed queue refresh and updates the list", async () => {
  await render().refresh();
  await render().select(row("chat").id);
  state.get.mockRejectedValue(new Error("unavailable"));
  state.list.mockResolvedValue([row("changed")]);
  await expect(render().refresh()).rejects.toThrow(
    "conversation.refreshFailed",
  );
  expect(render().active?.id).toBe("chat");
  expect(render().items[0]?.id).toBe("changed");
  expect(render().error).toBe("conversation.refreshFailed");
  state.get.mockResolvedValue(row("chat"));
  await render().retryRefresh();
  expect(render().error).toBe("");
  expect(state.start).not.toHaveBeenCalled();
});

it("does not report a failed local preference write as a rejected follow-up", async () => {
  await render().refresh();
  await render().select(row("chat").id);
  const write = vi.mocked(localStorage.setItem);
  write.mockImplementation((key) => {
    if (key.includes("model"))
      throw new DOMException("Full", "QuotaExceededError");
  });
  const receipt = await render().send("follow-up", model);
  expect(receipt.runId).toBe("run");
  expect(render().error).toBe("");
  expect(state.failure).toHaveBeenCalledWith(
    "conversation.model-preference",
    expect.anything(),
    1,
  );
  expect(state.start).toHaveBeenCalledOnce();
});
it("cancels a deferred retry when switching away from a failed chat", async () => {
  vi.useFakeTimers();
  await render().refresh();
  await render().select(row("first").id);
  state.get.mockClear().mockRejectedValueOnce(new Error("busy"));
  const refreshing = render().refresh();
  await vi.advanceTimersByTimeAsync(10);
  await render().select(row("second").id);
  await vi.advanceTimersByTimeAsync(200);
  await refreshing;
  expect(state.get).toHaveBeenCalledTimes(2);
  expect(render().active?.id).toBe("second");
  expect(render().error).toBe("");
});

it("does not restore a deleted pane from a catalog read that started before deletion", async () => {
  vi.useFakeTimers();
  const first = { ...row("one"), projectId: "a" };
  const second = { ...row("two"), projectId: "b" };
  state.catalog.mockResolvedValue([first, second]);
  await workspace().refresh();
  const late = deferred<Conversation[]>();
  const started = deferred<void>();
  state.catalog.mockImplementationOnce(() => { started.resolve(); return late.promise; });
  const refresh = workspace().refresh();
  await started.promise;
  notify("one", "a", true);
  late.resolve([first, second]);
  await refresh;
  expect(workspace().items.map(item => item.id)).toEqual(["two"]);
});

it.each([true, false])("keeps pending selections scoped to the deleted conversation (target removed=%s)", async target => {
  vi.useFakeTimers();
  const pending = deferred<boolean>();
  const prepare = (id: SessionId) => id === "next" ? pending.promise : undefined;
  const current = () => render("mode-b", undefined, "independent", prepare);
  await current().select("previous" as SessionId);
  const selection = current().select("next" as SessionId);
  notify(target ? "next" : "previous", undefined, true);
  pending.resolve(true);
  expect(await selection).toBe(!target);
  expect(current().active?.id).toBe(target ? "previous" : "next");
  expect(state.failure).not.toHaveBeenCalled();
});

it("discards an in-flight restore as soon as that conversation is deleted", async () => {
  vi.useFakeTimers();
  const pending = deferred<Conversation>();
  vi.mocked(localStorage.getItem).mockReturnValue("opening");
  state.get.mockReturnValueOnce(pending.promise);
  render();
  expect(render().restoring).toBe(true);
  notify("opening", undefined, true);
  pending.resolve(row("opening"));
  await vi.advanceTimersByTimeAsync(0);
  expect(render().active).toBeNull();
  expect(render().restoring).toBe(false);
  expect(state.failure).not.toHaveBeenCalled();
});

it("unmounts just the deleted preparation without waiting for its renderer", async () => {
  vi.useFakeTimers();
  await render().select("current" as SessionId);
  const { view, select } = render();
  const detach = view.attachSurface();
  const opened = deferred<void>();
  const stop = view.subscribeStage(() => {
    if (view.getStage()?.active?.id === "next") opened.resolve();
  });
  try {
    const selection = select("next" as SessionId, undefined, false, undefined, true);
    await opened.promise;
    notify("next", undefined, true);
    expect(view.getStage()).toBeUndefined();
    expect(await selection).toBe(false);
    expect(view.getSnapshot().active?.id).toBe("current");
    expect(state.failure).not.toHaveBeenCalled();
  } finally {
    stop();
    detach();
  }
});

function mountDraftOwner(account = "account") {
  const lifetime = new AbortController();
  let refs = 0;
  const drafts = {
    ready: true,
    signal: lifetime.signal,
    retain() {
      lifetime.signal.throwIfAborted();
      refs++;
      return () => {
        if (!--refs) lifetime.abort(new Error("Composer UI disposed"));
      };
    },
    removeComposerDraft: vi.fn(() => lifetime.signal.throwIfAborted()),
  };
  publishComposerDraftController(account, drafts as unknown as ComposerDraftController);
  return { drafts, unmount: drafts.retain() };
}

it("cleans a batch when the deletion event unmounts the composer before the reply", async () => {
  const other = mountDraftOwner("other-account");
  const first = mountDraftOwner();
  await render().refresh();
  await render().select(row("one").id);
  const batch = render();
  state.remove.mockImplementationOnce(async (id) => {
    notify(id, undefined, true);
    first.unmount();
  });
  await batch.remove(row("one").id);
  expect(first.drafts.removeComposerDraft).toHaveBeenCalledWith("mode:mode-b", "one");
  expect(first.drafts.signal.aborted).toBe(true);
  const next = mountDraftOwner();
  await batch.remove(row("two").id, true);
  expect(next.drafts.removeComposerDraft).toHaveBeenCalledWith("mode:mode-b", "two");
  expect(state.remove.mock.calls).toEqual([["one", false], ["two", true]]);
  expect(other.drafts.removeComposerDraft).not.toHaveBeenCalled();
  expect(state.failure).not.toHaveBeenCalled();
  next.unmount();
  other.unmount();
});

it("keeps a rejected deletion retryable without clearing the draft or leaking the owner", async () => {
  const { drafts, unmount } = mountDraftOwner();
  await render().refresh();
  await render().select(row("chat").id);
  const blocked = new Error("running");
  state.remove.mockRejectedValueOnce(blocked);
  await expect(render().remove(row("chat").id)).rejects.toBe(blocked);
  expect(drafts.removeComposerDraft).not.toHaveBeenCalled();
  expect(render().active?.id).toBe("chat");
  unmount();
  expect(drafts.signal.aborted).toBe(true);
});

it("reports a draft cleanup problem separately after a confirmed deletion", async () => {
  const { drafts, unmount } = mountDraftOwner();
  await render().refresh();
  await render().select(row("chat").id);
  const failure = new Error("storage offline");
  drafts.removeComposerDraft.mockImplementationOnce(() => { throw failure; });
  await expect(render().remove(row("chat").id)).resolves.toBeUndefined();
  expect(render().active).toBeNull();
  expect(state.failure).toHaveBeenCalledWith("conversation.delete.draft", failure, 1);
  expect(state.remove).toHaveBeenCalledOnce();
  unmount();
});

it("retries a stale transcript after deleting another conversation without repeating the deletion", async () => {
  await render().refresh();
  await render().select(row("keep").id);
  state.get.mockRejectedValue(new Error("offline"));
  await expect(render().remove(row("gone").id)).resolves.toBeUndefined();
  expect(render().error).toBe("conversation.refreshFailed");
  expect(render().active?.id).toBe("keep");
  state.get.mockResolvedValue(row("keep"));
  await render().retryRefresh();
  expect(render().error).toBe("");
  expect(state.remove).toHaveBeenCalledOnce();
});
