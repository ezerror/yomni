import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import type { CommandMenuDialogProps } from "@yomni/ui/command-menu";

type RenderState = {
  cursor: number;
  values: unknown[];
  effects: Map<number, { deps: readonly unknown[]; stop?: () => void }>;
  pending: (() => void)[];
};

const hooks = vi.hoisted(() => ({
  current: undefined as RenderState | undefined,
  search: vi.fn(),
}));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState(initial: unknown) {
    const state = hooks.current!;
    const index = state.cursor++;
    if (!(index in state.values)) state.values[index] = initial;
    return [
      state.values[index],
      (value: unknown) => {
        state.values[index] =
          typeof value === "function" ? value(state.values[index]) : value;
      },
    ];
  },
  useRef(initial: unknown) {
    const state = hooks.current!;
    const index = state.cursor++;
    return (state.values[index] ??= { current: initial });
  },
  useMemo(calculate: () => unknown) {
    return calculate();
  },
  useEffect(effect: () => (() => void) | undefined, deps: readonly unknown[]) {
    const state = hooks.current!;
    const index = state.cursor++;
    const previous = state.effects.get(index);
    if (
      previous &&
      deps.every((value, i) => Object.is(value, previous.deps[i]))
    )
      return;
    state.pending.push(() => {
      previous?.stop?.();
      state.effects.set(index, { deps, stop: effect() });
    });
  },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
vi.mock("@yomni/ui/capsule-toolbar", () => ({ CapsuleButton: "button" }));
vi.mock("@yomni/ui/command-menu", () => ({ CommandMenuDialog: "dialog" }));
vi.mock("@yomni/ui/icons", () => ({ MessageCircleQuestion: "icon" }));
vi.mock("../ui/app/conversation-api", () => ({
  conversationApi: { searchUserMessages: hooks.search },
}));

import { ConversationQuestionSearch } from "../ui/features/chat/ConversationQuestionSearch";
import { CONVERSATION_QUESTION_SEARCH_QUERY_LIMIT } from "../shared/search-limits";

function createRenderState(): RenderState {
  return { cursor: 0, values: [], effects: new Map(), pending: [] };
}

function render<T>(state: RenderState, component: () => T): T {
  state.cursor = 0;
  hooks.current = state;
  try {
    const result = component();
    for (const effect of state.pending.splice(0)) effect();
    return result;
  } finally {
    hooks.current = undefined;
  }
}

const activeDialogs = new Set<RenderState>();
function openSearch(sessionId = "chat", projectId = "project") {
  const button = createRenderState();
  const dialog = createRenderState();
  activeDialogs.add(dialog);
  const onOpenMessage = vi.fn(async (_id: string) => {});
  const trigger = () =>
    render(button, () =>
      ConversationQuestionSearch({ sessionId, projectId, onOpenMessage }),
    );
  trigger().props.children[0].props.onClick();
  return {
    onOpenMessage,
    menu(): CommandMenuDialogProps | undefined {
      const element = trigger().props.children[1] as false | ReactElement;
      if (!element) return undefined;
      const component = element.type as (
        props: unknown,
      ) => ReactElement<CommandMenuDialogProps>;
      return render(dialog, () => component(element.props)).props;
    },
    unmount() {
      activeDialogs.delete(dialog);
      for (const effect of dialog.effects.values()) effect.stop?.();
    },
  };
}

const hit = (messageId: string) => ({
  messageId,
  excerpt: "Question " + messageId,
  createdAt: "2026-11-30T12:00:00Z",
});

beforeEach(() => {
  vi.useFakeTimers();
  hooks.search.mockReset();
});
afterEach(() => {
  for (const state of activeDialogs)
    for (const effect of state.effects.values()) effect.stop?.();
  activeDialogs.clear();
  vi.useRealTimers();
});

it("keeps results available during pagination and selects an older result by its original message ID", async () => {
  const next = Promise.withResolvers<{
    hits: readonly ReturnType<typeof hit>[];
  }>();
  hooks.search
    .mockResolvedValueOnce({
      hits: [hit("recent")],
      nextOffset: 12,
    })
    .mockReturnValueOnce(next.promise);
  const search = openSearch();
  search.menu();
  await vi.advanceTimersByTimeAsync(0);
  const first = search.menu()!;
  expect(hooks.search).toHaveBeenCalledWith(
    "chat",
    "project",
    "",
    0,
    expect.any(AbortSignal),
  );
  await first.onSelect(first.items[1]!);
  first.onOpenChange(false);
  const loading = search.menu()!;
  expect(loading.items[0]?.id).toBe("message:recent");
  expect(loading.items[1]?.disabled).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(hooks.search).toHaveBeenLastCalledWith(
    "chat",
    "project",
    "",
    12,
    expect.any(AbortSignal),
  );
  next.resolve({ hits: [hit("recent"), hit("unloaded-history")] });
  await vi.advanceTimersByTimeAsync(0);
  const current = search.menu()!;
  expect(current.items.map(({ id }) => id)).toEqual([
    "message:recent",
    "message:unloaded-history",
  ]);
  await current.onSelect(current.items[1]!);
  expect(search.onOpenMessage).toHaveBeenCalledWith("unloaded-history");
  current.onOpenChange(false);
  expect(search.menu()).toBeUndefined();
});

it("ignores late responses for an older query and invalidates the request when the session leaves", async () => {
  const first = Promise.withResolvers<{
    hits: readonly ReturnType<typeof hit>[];
  }>();
  const result = Promise.withResolvers<{
    hits: readonly ReturnType<typeof hit>[];
  }>();
  hooks.search
    .mockResolvedValueOnce({ hits: [] })
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({ hits: [hit("current")] })
    .mockReturnValueOnce(result.promise);
  const search = openSearch();
  search.menu();
  await vi.advanceTimersByTimeAsync(0);
  search.menu()!.onQueryChange!("old");
  search.menu();
  await vi.advanceTimersByTimeAsync(120);
  const oldSignal = hooks.search.mock.calls[1]?.[4] as AbortSignal;
  search.menu()!.onQueryChange!("  now  ");
  expect(oldSignal.aborted).toBe(true);
  expect(search.menu()!.items).toEqual([]);
  await vi.advanceTimersByTimeAsync(120);
  expect(hooks.search).toHaveBeenLastCalledWith(
    "chat",
    "project",
    "now",
    0,
    expect.any(AbortSignal),
  );
  first.resolve({ hits: [hit("stale")] });
  await vi.advanceTimersByTimeAsync(0);
  expect(search.menu()!.items.map(({ id }) => id)).toEqual(["message:current"]);
  search.menu()!.onQueryChange!("leaving");
  search.menu();
  await vi.advanceTimersByTimeAsync(120);
  const signal = hooks.search.mock.calls[3]?.[4] as AbortSignal;
  search.unmount();
  expect(signal.aborted).toBe(true);
  result.resolve({ hits: [hit("other-session")] });
});

it("shows the shared query length limit without issuing an invalid request", async () => {
  hooks.search.mockResolvedValue({ hits: [] });
  const search = openSearch();
  search.menu();
  await vi.advanceTimersByTimeAsync(0);
  search.menu()!.onQueryChange!(
    "x".repeat(CONVERSATION_QUESTION_SEARCH_QUERY_LIMIT + 1),
  );
  expect(search.menu()!.emptyLabel).toBe("conversation.questionSearchShorten");
  await vi.advanceTimersByTimeAsync(120);
  expect(hooks.search).toHaveBeenCalledTimes(1);
});
