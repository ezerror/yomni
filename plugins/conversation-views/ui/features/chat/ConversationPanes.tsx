import {
  createContext,
  memo,
  useContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  use,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { RetainedPanelScope, SurfacePreparation, usePagePreparation, usePanels } from "@yomni/ui-runtime";
import type { SessionId } from "@yomni/contracts";
import { alignConversationEnd, isConversationEndScroll } from "./conversation-reading-position";
import { ColdTranscript, resumeVirtualTurns } from "./virtual-turn-observer";
import { ComposerSlot } from "./ChatComposer";
import { useConversationViewSelection, type ConversationView, type ConversationViewStore } from "./conversation-view";

// Event handlers need the live DOM selection, not a render whenever the
// pane is parked. Components with visibility effects subscribe separately.
const PaneVisibility = createContext<(() => boolean) | undefined>(undefined);
const PaneActive = createContext(true);
export const useConversationPaneVisible = () => useContext(PaneVisibility);
export const useConversationPaneActive = (observe = true) => observe ? use(PaneActive) : true;

type Entry = {
  view: ConversationView;
  content: ReactNode;
};

function DockSubscription({ view }: { view: ConversationViewStore }) {
  const { needsDock, retained, visible, preparedSlots } = usePanels();
  const fallback = retained.length > 0 || visible;
  useLayoutEffect(() => {
    if (needsDock) return view.attachDock(needsDock, preparedSlots?.whenReady);
    if (fallback) return view.attachDock();
  }, [needsDock, fallback, view, preparedSlots]);
  return null;
}

type PaneProps = {
  view: ConversationViewStore;
  projectId: string;
  accountKey: string;
  recentIds: readonly SessionId[];
  prefetch(id: SessionId, signal: AbortSignal): Promise<ConversationView["active"] | undefined>;
  canRetain(id: string): boolean;
  covered?: boolean;
  scopePane(sessionId: string, pane: ReactNode): ReactNode;
  render(snapshot: ConversationView, retained: boolean): ReactNode;
};

// Keep virtual heights on device pixels across window zoom and display
// changes. One listener covers the active and retained project panes.
function followPixelSize(node: HTMLDivElement | null) {
  const win = node?.ownerDocument.defaultView;
  if (!node || !win?.matchMedia) return;
  let query: MediaQueryList;
  const update = () => {
    const ratio = win.devicePixelRatio || 1;
    node.style.setProperty("--conversation-pixel", `${1 / ratio}px`);
    query = win.matchMedia(`(resolution: ${ratio}dppx)`);
    query.addEventListener("change", update, { once: true });
  };
  update();
  return () => query.removeEventListener("change", update);
}

export function ConversationPanes({
  scope, route, resolving, projects, ...props
}: PaneProps & {
  scope: string;
  route?: string | undefined;
  resolving: boolean;
  projects: readonly { id: string }[];
}) {
  // The parent keys this boundary by account. Keep at most one prior project
  // until its replacement has committed; never rebind old editors to a new store.
  const previous = useRef<{ scope: string; props: PaneProps } | undefined>(undefined);
  const selected = useConversationViewSelection(route ? props.view : undefined, active => active?.id, undefined);
  const last = previous.current;
  const retain = route && route !== selected && !props.covered && last && !last.props.covered &&
    (last.scope !== scope || resolving) &&
    (!last.props.projectId || last.props.projectId === "independent" ||
      projects.some(project => project.id === last.props.projectId)) ? last : undefined;
  useLayoutEffect(() => {
    if (!retain) previous.current = { scope, props };
  });
  const scopes = retain ? [retain] : [];
  if (retain?.scope !== scope) scopes.push({ scope, props });
  return (
    <div ref={followPixelSize} className="conversation-panes">
      {scopes.map(item => (
        <ScopedPanes
          key={item.scope}
          {...item.props}
          outgoing={item === retain}
          entering={!!retain && item !== retain}
        />
      ))}
    </div>
  );
}

function ScopedPanes({
  view,
  render,
  projectId,
  accountKey,
  recentIds,
  scopePane,
  prefetch,
  canRetain,
  covered = false,
  outgoing,
  entering,
}: PaneProps & { outgoing: boolean; entering: boolean }) {
  const [draftReady, setDraftReady] = useState(false);
  const onDraftReady = useCallback(() => setDraftReady(true), []);
  const [shown, setShown] = useState(view.getSnapshot);
  const [failed, setFailed] = useState(() => new Set<string>());
  const [preview, setPreview] = useState<ConversationView & { suggested?: boolean }>();
  const staged = useSyncExternalStore(view.subscribeStage, view.getStage);
  const openingEditor = useSyncExternalStore(view.subscribeStage, view.getOpeningEditor);
  const host = useRef<HTMLDivElement>(null);
  const recent = useRef<{
    render: typeof render;
    entries: readonly Entry[];
    shown: ConversationView;
  } | undefined>(undefined);

  useLayoutEffect(() => view.attachSurface(), [view]);
  // Fill spare capacity one pane at a time. Never replace a visited pane,
  // publish a selection or start work while another pane is still preparing.
  const candidate = covered || outgoing || entering || openingEditor ? undefined : recentIds.find(id =>
    !failed.has(id) && id !== shown.active?.id && id !== preview?.active?.id &&
    !recent.current?.entries.some(entry => entry.view.active?.id === id));
  useEffect(() => {
    const active = shown.active;
    if (!candidate || staged || (!active && !draftReady) || (recent.current?.entries.length ?? 0) >= 4) return;
    const controller = new AbortController();
    let idle: number | undefined;
    const schedule = () => {
      if (idle !== undefined || (active && !view.isReady(active)) ||
          (preview?.active && preview.generation === shown.generation + 1 && !view.isReady(preview.active))) return;
      idle = window.requestIdleCallback(async () => {
        if (document.hidden || view.getSnapshot() !== shown || view.getStage()) return;
        const next = await prefetch(candidate, controller.signal).catch(() => undefined);
        if (next && !controller.signal.aborted && view.getSnapshot() === shown && !view.getStage())
          setPreview({ active: next, generation: shown.generation + 1 });
      });
    };
    const stop = view.subscribeReady(schedule);
    schedule();
    return () => {
      stop();
      if (idle !== undefined) window.cancelIdleCallback(idle);
      controller.abort();
    };
  }, [candidate, draftReady, prefetch, preview, shown, staged, view]);
  // A deliberate hover can borrow the spare foreground slot after normal
  // preparation. Never evict a visited or preloaded conversation for it.
  useEffect(() => {
    if (covered || outgoing || entering || staged || openingEditor || (!shown.active && !draftReady) ||
        (candidate && (recent.current?.entries.length ?? 0) < 4)) return;
    const lifetime = new AbortController();
    const stop = view.onIntent((id, hover) => {
      const available = () => {
        const entries = recent.current?.entries;
        return entries && entries.length < 5 && !failed.has(id) &&
          !entries.some(entry => entry.view.active?.id === id) &&
          (!preview?.active || view.isReady(preview.active)) &&
          !document.hidden && view.getSnapshot() === shown && !view.getStage() && !view.getOpeningEditor();
      };
      if (!available()) return;
      const signal = AbortSignal.any([lifetime.signal, hover]);
      const idle = window.requestIdleCallback(async () => {
        if (!available() || signal.aborted) return;
        const next = await prefetch(id, signal).catch(() => undefined);
        if (next && !signal.aborted && available())
          setPreview({ active: next, generation: shown.generation + 1, suggested: true });
      });
      signal.addEventListener("abort", () => window.cancelIdleCallback(idle), { once: true });
    });
    return () => {
      lifetime.abort();
      stop();
    };
  }, [view, covered, outgoing, entering, staged, openingEditor, shown, draftReady, candidate, preview, failed, prefetch]);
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
      // During a project handoff the parent also changes visibility. Commit
      // both together, otherwise the draft can be visible for one frame.
      if (host.current?.inert || !active || !prepared || !previous || !panes ||
          !view.isReady(active) || previous.shown.active?.id === active.id) {
        setShown(next);
        return;
      }
      // Both cached and staged panes already own their editor and scroll viewport.
      // Present the selected pane before scheduling its React visibility effects.
      for (const pane of panes) {
        if (!(pane instanceof HTMLElement)) continue;
        const visible = String(pane.dataset.conversationId === active.id);
        if (pane.dataset.conversationVisible === visible) continue;
        pane.dataset.conversationVisible = visible;
        // A parked, unvisited transcript can lose scrollTop while Chromium
        // skips layout. Align at the selected dock width before the first
        // paint, without moving a retained or explicitly restored viewport.
        if (visible === "true" && pane.dataset.conversationGeometry === "ready" &&
            !pane.hasAttribute("data-conversation-visited")) {
          queueMicrotask(() => {
            // Plain chat switches defer dock publication and keep their width.
            if (view.getDock() !== next || !pane.isConnected ||
                pane.dataset.conversationVisible !== "true" ||
                pane.hasAttribute("data-conversation-reading")) return;
            const viewport = pane.querySelector<HTMLElement>(".conversation-scroller .messages");
            if (viewport?.closest("[data-prepare-follow-latest]")) alignConversationEnd(viewport);
          });
        }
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
    // A retained entry can be older than the generation that selected it.
    // Recreate it for a same-session reselection only while it is the
    // requested foreground, never just because it is being parked again.
    const reselect = snapshot === shown && previous?.shown !== snapshot &&
      previous?.shown.active?.id === snapshot.active?.id;
    // A page on top may change its own route repeatedly. Keep the existing
    // elements while covered, but still honour snapshot changes and eviction.
    // The next foreground render receives the current callbacks and props.
    if (!reselect && (covered || previous?.render === render) && saved && saved.view.active === snapshot.active)
      return saved;
    return { view: snapshot, content: render(snapshot, !!snapshot.active) };
  };
  const primary = keep(shown);
  const pending = staged?.active && staged.active.id !== shown.active?.id ? keep(staged)
    : preview?.active && preview.generation === shown.generation + 1 &&
      (!preview.suggested || !openingEditor || openingEditor === preview.active.id) &&
      !failed.has(preview.active.id) && preview.active.id !== shown.active?.id && canRetain(preview.active.id) ? keep(preview) : undefined;
  // Keep recently displayed transcripts in access order. Reserve a slot for
  // preparation so a cold selection never mounts more than five workspaces.
  const entries = pending ? [primary, pending] : [primary];
  for (const entry of recent.current?.entries ?? []) {
    if (entries.length >= 5) break;
    const id = entry.view.active?.id;
    if (!id || id === primary.view.active?.id || id === pending?.view.active?.id ||
        failed.has(id) || !canRetain(id)) continue;
    if (preview?.suggested && entry.view.active === preview.active && pending?.view.active !== preview.active) continue;
    // Cancel speculative work when a different foreground selection wins.
    if (staged && preview?.active === entry.view.active && entry.view.active && !view.isReady(entry.view.active)) continue;
    entries.push(keep(entry.view));
  }
  const reportFailure = useCallback((id: string) => {
    setFailed(previous => new Set(previous).add(id));
  }, []);
  const panes = new Map(entries.map((entry) => [entry.view.active?.id ?? "", entry]));
  const ids = new Set([...panes.keys(), ...recentIds]);
  if (openingEditor) ids.add(openingEditor);
  useLayoutEffect(() => {
    recent.current = { render, entries, shown };
    if (shown.active && failed.has(shown.active.id) && view.isReady(shown.active)) {
      const recovered = new Set(failed);
      recovered.delete(shown.active.id);
      setFailed(recovered);
    }
    if (preview && pending?.view.active !== preview.active) setPreview(undefined);
  });
  return (
    <div
      ref={host}
      className="conversation-scope"
      inert={outgoing || entering}
      style={entering ? { visibility: "hidden" } : undefined}
    >
      <DockSubscription view={view} />
      {[...ids].sort().map((id) => {
        const entry = panes.get(id);
        if (entering && entry === primary) return null;
        return (
          <PaneSlot
            key={id}
            sessionId={id}
            projectId={projectId}
            accountKey={accountKey}
            view={view}
            entry={entry ?? (openingEditor === id
              ? { opening: id, content: scopePane(id, <WaitingForTranscript />) }
              : undefined)}
            visible={entry === primary}
            onFailure={reportFailure}
            onDraftReady={onDraftReady}
          />
        );
      })}
    </div>
  );
}

// The navigation summary already verified this project. Open its catalog
// and dock alongside the editor, but keep the destination hidden until the
// transcript and all controls in the same preparation boundary have committed.
function WaitingForTranscript() {
  usePagePreparation(true);
  return null;
}

type PaneEntry = Entry | { view?: undefined; opening: string; content: ReactNode };

// Keep the slot context stable for parked editors when only the selected
// conversation changes. Slot invalidations still reach their own subscribers.
const PaneSlot = memo(function PaneSlot({
  projectId, accountKey, sessionId, view, entry, visible, onFailure, onDraftReady,
}: {
  projectId: string;
  accountKey: string;
  sessionId: string;
  view: ConversationViewStore;
  entry: PaneEntry | undefined;
  visible: boolean;
  onFailure(id: string): void;
  onDraftReady(): void;
}) {
  return (
    <ComposerSlot sessionId={sessionId} projectId={projectId} accountKey={accountKey}>
      {entry && <ConversationPane {...{ view, entry, visible, onFailure, onDraftReady }} />}
    </ComposerSlot>
  );
});

const ConversationPane = memo(function ConversationPane({
  view,
  entry,
  onDraftReady,
  onFailure,
  visible,
}: {
  view: ConversationViewStore;
  entry: PaneEntry;
  onDraftReady(): void;
  onFailure(id: string): void;
  visible: boolean;
}) {
  const pane = useRef<HTMLDivElement>(null);
  const reading = useRef(false);
  // Readiness changes geometry and focus only. It does not alter the JSX.
  const [readiness] = useState(() => Promise.withResolvers<() => boolean>());
  const failedPreparation = useRef<unknown>(null);
  const [isVisible] = useState(() => () =>
    pane.current?.dataset.conversationVisible === "true" && !pane.current.parentElement?.inert);
  const snapshot = entry.view?.active;
  const cold = useRef(!entry.view || (!!snapshot && view.getStage()?.active === snapshot));
  const sessionId = entry.view ? snapshot?.id : entry.opening;
  useLayoutEffect(() => {
    const element = pane.current;
    if (!element) return;
    // A sibling dock can be wider or narrower. Preserve this pane's last
    // size while parked so Chromium cannot clamp scrollTop on hidden reflow.
    const size = new ResizeObserver(([entry]) => {
      if (!entry || !isVisible()) return;
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) {
        element.dataset.parkedWidth = String(width);
        element.dataset.parkedHeight = String(height);
      }
    });
    size.observe(element);
    return () => size.disconnect();
  }, [isVisible]);
  useLayoutEffect(() => {
    // Measure the final viewport once the nested controls have committed.
    if (!snapshot) return;
    // Preparation can fail before the transcript arrives. Relay that result
    // to the selection as soon as it has a snapshot to settle.
    if (failedPreparation.current != null) {
      view.settleChat(snapshot, failedPreparation.current);
      onFailure(snapshot.id);
      return;
    }
    let frame: number | undefined;
    let disposed = false;
    const root = pane.current;
    const alignLatest = (viewport: HTMLElement) => {
      if (reading.current || !viewport.closest("[data-prepare-follow-latest]")) return;
      alignConversationEnd(viewport);
    };
    const check = (ready: () => boolean) => {
      if (disposed || !root || failedPreparation.current != null) return;
      let presented = false;
      const viewport = root.querySelector<HTMLElement>(".conversation-scroller .messages");
      const composer = root.querySelector<HTMLElement>(".composer, [data-composer-unavailable]");
      // Centered empty chats intentionally hide the scroller. Measure the
      // composer instead and still wait for all its controls.
      if (composer && !snapshot.messages.length && composer.closest(".workspace.new-conversation")) {
        presented = composer.clientHeight > 0;
      } else if (viewport && composer) {
        alignLatest(viewport);
        if (viewport.clientHeight > 0 &&
            (!snapshot.messages.length || viewport.querySelector('[data-message-id]:not(.virtual-turn-body[data-rendered="false"] *)'))) {
          const bounds = viewport.getBoundingClientRect();
          const missing = [...viewport.querySelectorAll('.virtual-turn-body[data-rendered="false"], .markdown-render-pending')].some((element) => {
            const range = element.getBoundingClientRect();
            return Math.min(range.bottom, bounds.bottom) - Math.max(range.top, bounds.top) > 2;
          });
          presented = !missing;
        }
      }
      // Scroll alignment can bring a previously parked turn into view.
      // Its own plugin controls must also finish before promotion.
      if (presented && ready()) {
        // The dock may take several frames. Suspending this foreground
        // scroller in between can reset scrollTop to zero before promotion.
        if (view.getStage()?.active !== snapshot) root.dataset.conversationGeometry = "ready";
        view.settleChat(snapshot);
        return;
      }
      frame = requestAnimationFrame(() => check(ready));
    };
    // Child layout effects and scroll restoration run before this microtask.
    void readiness.promise.then(check);
    return () => {
      disposed = true;
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (pane.current) delete pane.current.dataset.conversationGeometry;
      view.forgetChat(snapshot);
    };
  }, [readiness, snapshot, view, onFailure]);
  useLayoutEffect(() => {
    if (!visible || !snapshot) return;
    const node = pane.current;
    let cancelled = false;
    let frame: number | undefined;
    let idle: number | undefined;
    void readiness.promise.then(() => {
      if (cancelled || !node) return;
      node.dataset.conversationGeometry = "ready";
      node.dataset.conversationVisited = "true";
      frame = requestAnimationFrame(() => {
        idle = window.requestIdleCallback(() => {
          if (!isVisible()) return;
          const viewport = node.querySelector(".conversation-scroller .messages");
          if (viewport) resumeVirtualTurns(viewport);
        });
        const focused = document.activeElement;
        if (focused?.checkVisibility({ visibilityProperty: true }) &&
            focused.closest('input, textarea, [contenteditable="true"], [role="dialog"]')) return;
        node?.querySelector<HTMLElement>(".composer textarea, .composer [contenteditable=true]")
          ?.focus({ preventScroll: true });
      });
    });
    return () => {
      cancelled = true;
      if (idle !== undefined) window.cancelIdleCallback(idle);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [visible, readiness, snapshot?.id, isVisible]);
  return (
    <div
      ref={pane}
      className="conversation-pane"
      data-conversation-visible={visible}
      data-conversation-id={sessionId}
      data-conversation-prepared="false"
      onScrollCapture={(event) => {
        const viewport = event.target;
        if (isVisible() &&
            viewport instanceof HTMLElement && viewport.matches(".conversation-scroller .messages") &&
            !isConversationEndScroll(viewport) &&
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
      <PaneVisibility.Provider value={isVisible}>
        <PaneActive.Provider value={visible}>
          <SurfacePreparation
            visible={visible}
            onReady={(ready = () => true) => {
              if (pane.current) pane.current.dataset.conversationPrepared = "true";
              readiness.resolve(ready);
              if (!snapshot) onDraftReady();
            }}
            onError={(error) => {
              failedPreparation.current = error;
              if (!snapshot) return;
              view.settleChat(snapshot, error);
              onFailure(snapshot.id);
            }}
          >
            <RetainedPanelScope
              active={visible}
              sessionId={sessionId}
              opening={cold.current}
            >
              <ColdTranscript.Provider value={cold.current}>
                {entry.content}
              </ColdTranscript.Provider>
            </RetainedPanelScope>
          </SurfacePreparation>
        </PaneActive.Provider>
      </PaneVisibility.Provider>
    </div>
  );
});
