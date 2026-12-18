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
import { RetainedPanelScope, SurfacePreparation } from "@yomni/ui-runtime";
import { ComposerSlot } from "./ChatComposer";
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
  projectId,
  accountKey,
  recentIds,
  canRetain,
}: {
  view: ConversationViewStore;
  projectId: string;
  accountKey: string;
  recentIds: readonly string[];
  canRetain(id: string): boolean;
  render(snapshot: ConversationView, retained: boolean): ReactNode;
}) {
  const [shown, setShown] = useState(view.getSnapshot);
  const staged = useSyncExternalStore(view.subscribeStage, view.getStage);
  const host = useRef<HTMLDivElement>(null);
  const recent = useRef<{
    render: typeof render;
    entries: readonly Entry[];
    shown: ConversationView;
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
      if (!active || !prepared || !previous || !panes ||
          !view.canPresent(active) || previous.shown.active?.id === active.id) {
        setShown(next);
        return;
      }
      // Both cached and staged panes already own their editor and scroll viewport.
      // Present the selected pane before scheduling its React visibility effects.
      for (const pane of panes) {
        if (!(pane instanceof HTMLElement)) continue;
        const visible = String(pane.dataset.conversationId === active.id);
        if (pane.dataset.conversationVisible !== visible)
          pane.dataset.conversationVisible = visible;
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
  // Keep recently displayed transcripts in access order. Reserve a slot for
  // preparation so a cold selection never mounts more than five workspaces.
  const entries = pending ? [primary, pending] : [primary];
  for (const entry of recent.current?.entries ?? []) {
    if (entries.length >= 5) break;
    const id = entry.view.active?.id;
    if (!id || id === primary.view.active?.id || id === pending?.view.active?.id ||
        !canRetain(id)) continue;
    entries.push(keep(entry.view));
  }
  const panes = new Map(entries.map((entry) => [entry.view.active?.id ?? "", entry]));
  const ids = new Set([...panes.keys(), ...recentIds]);
  useLayoutEffect(() => {
    recent.current = { render, entries, shown };
  });
  return (
    <div ref={host} className="conversation-panes">
      {[...ids].sort().map((id) => {
        const entry = panes.get(id);
        return (
          <ComposerSlot key={id} sessionId={id} projectId={projectId} accountKey={accountKey}>
            {entry && <ConversationPane view={view} entry={entry} visible={entry === primary} />}
          </ComposerSlot>
        );
      })}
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
    let frame: number | undefined;
    let disposed = false;
    const root = pane.current;
    let presented = false;
    const alignLatest = (viewport: HTMLElement) => {
      if (reading.current || !viewport.closest("[data-prepare-follow-latest]")) return;
      const end = viewport.scrollHeight - viewport.clientHeight;
      if (Math.abs(end - viewport.scrollTop) > 1) viewport.scrollTop = end;
    };
    const check = () => {
      if (disposed || !root) return;
      const viewport = root.querySelector<HTMLElement>(".conversation-scroller .messages");
      const composer = root.querySelector<HTMLElement>(".composer, [data-composer-unavailable]");
      // Centered empty chats intentionally hide the scroller. Measure the
      // composer instead and still wait for all controls and the status bar.
      if (composer && !snapshot.messages.length && composer.closest(".workspace.new-conversation")) {
        presented = composer.clientHeight > 0;
      } else if (viewport && composer) {
        alignLatest(viewport);
        if (!presented && viewport.clientHeight > 0 &&
            (!snapshot.messages.length || viewport.querySelector('[data-message-id]:not(.virtual-turn-body[data-rendered="false"] *)'))) {
          const bounds = viewport.getBoundingClientRect();
          const missing = [...viewport.querySelectorAll('.virtual-turn-body[data-rendered="false"]')].some((element) => {
            const range = element.getBoundingClientRect();
            return Math.min(range.bottom, bounds.bottom) - Math.max(range.top, bounds.top) > 2;
          });
          if (!missing) {
            presented = true;
            view.presentTranscript(snapshot);
          }
        }
      }
      if (presented && composer && preparationReady.current) {
        root.dataset.conversationGeometry = "ready";
        view.settleChat(snapshot);
        return;
      }
      frame = requestAnimationFrame(check);
    };
    // Child layout effects and scroll restoration run before this microtask.
    queueMicrotask(check);
    return () => {
      disposed = true;
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (pane.current) delete pane.current.dataset.conversationGeometry;
      view.forgetChat(snapshot);
    };
  }, [snapshot, view]);
  useLayoutEffect(() => {
    if (!visible || !snapshot) return;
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
        if (isVisible() &&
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
        if ((event.target as Element).closest(".messages")) {
          reading.current = true;
          if (pane.current) pane.current.dataset.conversationReading = "true";
        }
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
          <RetainedPanelScope active={visible}>{entry.content}</RetainedPanelScope>
        </SurfacePreparation>
      </PaneVisibility.Provider>
    </div>
  );
});
