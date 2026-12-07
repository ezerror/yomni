import {
  createContext,
  memo,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { SurfacePreparation } from "@yomni/ui-runtime";
import type { ConversationView, ConversationViewStore } from "./conversation-view";

const PaneVisibility = createContext<{
  visible: boolean;
  isVisible: () => boolean;
} | undefined>(undefined);

export const useConversationPaneVisible = () => useContext(PaneVisibility)?.isVisible;
export const useConversationPaneActive = () => useContext(PaneVisibility)?.visible ?? true;

type Entry = {
  view: ConversationView;
  content: ReactNode;
};

export function ConversationPanes({
  view,
  render,
}: {
  view: ConversationViewStore;
  render(snapshot: ConversationView, retained: boolean): ReactNode;
}) {
  const [shown, setShown] = useState(view.getSnapshot);
  const staged = useSyncExternalStore(view.subscribeStage, view.getStage);
  const host = useRef<HTMLDivElement>(null);
  const recent = useRef<{
    render: typeof render;
    entries: readonly Entry[];
    shown: ConversationView;
    preparing: boolean;
  } | undefined>(undefined);

  useLayoutEffect(() => view.attachSurface(), [view]);
  useLayoutEffect(() => {
    let frame = 0;
    let timer = 0;
    const refresh = () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      const next = view.getSnapshot();
      const previous = recent.current;
      const active = next.active;
      const panes = host.current?.children;
      const prepared = active && previous?.entries.some((entry) => entry.view.active === active);
      if (!active || !prepared || !previous || previous.preparing || !panes ||
          !view.isReady(active) || previous.shown.active?.id === active.id) {
        setShown(next);
        return;
      }
      // Cached panes already own their draft, controls, and scroll viewport.
      // Present the selected pane before scheduling its React visibility effects.
      for (const pane of panes) {
        if (pane instanceof HTMLElement)
          pane.dataset.conversationVisible = String(pane.dataset.conversationId === active.id);
      }
      frame = requestAnimationFrame(() => {
        timer = window.setTimeout(() => setShown(view.getSnapshot()), 0);
      });
    };
    const stop = view.subscribe(refresh);
    if (view.getSnapshot() !== recent.current?.shown) refresh();
    return () => {
      stop();
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [view]);
  const keep = (snapshot: ConversationView): Entry => {
    const previous = recent.current;
    const saved = previous?.entries.find((entry) => entry.view.active?.id === snapshot.active?.id);
    if (previous?.render === render && saved && saved.view.active === snapshot.active &&
        !(previous.shown.active?.id === snapshot.active?.id && previous.shown !== snapshot))
      return saved;
    return { view: snapshot, content: render(snapshot, !!snapshot.active) };
  };
  const primary = keep(shown);
  const pending = staged?.active && staged.active.id !== shown.active?.id ? keep(staged) : undefined;
  const previousInactive = recent.current?.entries.find((entry) =>
    entry.view.active && entry.view.active.id !== primary.view.active?.id &&
    entry.view.active.id !== pending?.view.active?.id);
  const inactive = previousInactive ? keep(previousInactive.view) : undefined;
  const entries = [primary, pending, inactive].filter((entry) => entry !== undefined);
  useLayoutEffect(() => {
    recent.current = { render, entries, shown, preparing: !!pending };
  });
  return (
    <div ref={host} className="conversation-panes">
      {[...entries].sort((a, b) => (a.view.active?.id ?? "").localeCompare(b.view.active?.id ?? "")).map((entry) => (
        <ConversationPane
          key={entry.view.active?.id ?? ""}
          view={view}
          entry={entry}
          visible={entry === primary}
        />
      ))}
    </div>
  );
}

const ConversationPane = memo(function ConversationPane({
  view,
  entry,
  visible,
}: {
  view: ConversationViewStore;
  entry: Entry;
  visible: boolean;
}) {
  const pane = useRef<HTMLDivElement>(null);
  const reading = useRef(false);
  const [prepared, setPrepared] = useState(false);
  const preparationReady = useRef(false);
  const [isVisible] = useState(() => () => pane.current?.dataset.conversationVisible === "true");
  const visibility = useMemo(() => ({ visible, isVisible }), [visible, isVisible]);
  const snapshot = entry.view.active;
  useLayoutEffect(() => {
    if (!snapshot) return;
    let frame: number;
    let prior = "";
    let steadySince = 0;
    const alignLatest = (viewport: HTMLElement) => {
      if (reading.current || !viewport.closest("[data-prepare-follow-latest]")) return;
      const end = viewport.scrollHeight - viewport.clientHeight;
      if (Math.abs(end - viewport.scrollTop) > 1) viewport.scrollTop = end;
    };
    const check = (now: number) => {
      const root = pane.current;
      const viewport = root?.querySelector<HTMLElement>(".conversation-scroller .messages");
      const composer = root?.querySelector<HTMLElement>(".composer");
      if (viewport && (composer || root?.querySelector("[data-composer-unavailable]"))) {
        alignLatest(viewport);
        const bounds = viewport.getBoundingClientRect();
        const missing = [...viewport.querySelectorAll('.virtual-turn-body[data-rendered="false"]')].some((element) => {
          const range = element.getBoundingClientRect();
          return Math.min(range.bottom, bounds.bottom + 48) - Math.max(range.top, bounds.top - 48) > 2;
        });
        const ready = bounds.height > 0 && !missing &&
          (!snapshot.messages.length || !!viewport.querySelector("[data-message-id]"));
        const signature = ready
          ? `${viewport.scrollTop}:${viewport.scrollHeight}:${bounds.width}:${bounds.height}:${composer?.offsetHeight}`
          : "";
        if (signature !== prior) {
          prior = signature;
          steadySince = now;
        } else if (signature && preparationReady.current && now - steadySince >= 80) {
          if (root) root.dataset.conversationGeometry = "ready";
          view.settleChat(snapshot);
          return;
        }
      }
      frame = requestAnimationFrame(check);
    };
    frame = requestAnimationFrame(check);
    return () => {
      cancelAnimationFrame(frame);
      if (pane.current) delete pane.current.dataset.conversationGeometry;
      view.forgetChat(snapshot);
    };
  }, [snapshot, view]);
  useLayoutEffect(() => {
    if (!visible || !snapshot || !prepared) return;
    const node = pane.current;
    const frame = requestAnimationFrame(() => {
      const focused = document.activeElement;
      if (focused?.checkVisibility({ visibilityProperty: true }) &&
          focused.closest('input, textarea, [contenteditable="true"], [role="dialog"]')) return;
      node?.querySelector<HTMLElement>(".composer textarea, .composer [contenteditable=true]")
        ?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [visible, prepared, snapshot?.id]);
  return (
    <div
      ref={pane}
      className="conversation-pane"
      data-conversation-visible={visible}
      data-conversation-id={snapshot?.id}
      data-conversation-prepared={prepared}
      onScrollCapture={(event) => {
        const viewport = event.target;
        if (pane.current?.dataset.conversationGeometry === "ready" && isVisible() &&
            viewport instanceof HTMLElement && viewport.matches(".conversation-scroller .messages") &&
            viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop > 2) {
          reading.current = true;
          if (pane.current) pane.current.dataset.conversationReading = "true";
        }
      }}
      onPointerDownCapture={(event) => {
        if ((event.target as Element).closest(".messages")) reading.current = true;
      }}
      onWheelCapture={(event) => {
        if ((event.target as Element).closest(".messages")) reading.current = true;
      }}
      onKeyDownCapture={(event) => {
        if (["ArrowUp", "PageUp", "Home"].includes(event.key) &&
            (event.target as Element).closest(".messages")) reading.current = true;
      }}
    >
      <PaneVisibility.Provider value={visibility}>
        <SurfacePreparation
          visible={visible}
          onReady={() => {
            preparationReady.current = true;
            setPrepared(true);
          }}
          onError={(error) => { if (snapshot) view.settleChat(snapshot, error); }}
        >
          {entry.content}
        </SurfacePreparation>
      </PaneVisibility.Provider>
    </div>
  );
});
