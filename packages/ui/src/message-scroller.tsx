"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type Ref } from "react";
import { cx, useUi } from "./provider.js";
import { ArrowDown } from "./icons.js";
import { Tooltip } from "./tooltip.js";
import { useChatViewportWidth } from "./chat-viewport-width.js";

type NavigationAction = { label: string; onSelect: () => void };
export interface MessageScrollerProps extends HTMLAttributes<HTMLDivElement> {
  navigation?: "rail" | undefined;
  navigationActions?: ReadonlyMap<string, NavigationAction> | undefined;
  followOutput?: boolean;
  /** Recognize deferred scroll events from a caller that owns live-edge alignment. */
  isFollowingOutput?: (viewport: HTMLDivElement) => boolean;
  followThreshold?: number;
  onFollowChange?: (following: boolean) => void;
  label?: string;
  busy?: boolean;
  /** Reset navigation and scroll gestures when this viewport shows another transcript. */
  transcriptId?: string | undefined;
  viewportRef?: Ref<HTMLDivElement>;
  /** Reserve symmetric scrollbar gutters and publish the usable width on the nearest matching container. */
  viewportWidthScope?: string | undefined;
  viewportClassName?: string;
  contentClassName?: string;
  viewportProps?: HTMLAttributes<HTMLDivElement>;
}
type Entry = { id: string; label: string; description: string; target: HTMLElement };
type NavigationRow = { target: HTMLElement; id: string; role: string | undefined; eligible: boolean; excerpt: string };
const rowSelector = "[data-message-id], [data-slot=message]";
const anchorSelector = "p, pre, li, h1, h2, h3, h4, h5, h6, blockquote, .yomni-tool-execution, [data-message-id], [data-slot=message]";

/** Read only the preview, never materialize an arbitrarily long transcript subtree. */
function previewText(row: HTMLElement, limit: number): string {
  const root = row.querySelector(".message-content, [data-slot=message-content]") ?? row;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        return (node as Element).matches("script, style, [hidden], [aria-hidden=true], .yomni-agent-reasoning, .yomni-agent-activity, .message-actions")
          ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let text = "", space = false, scanned = 0, visited = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (++visited > 256) return text ? text + "…" : "";
    for (const character of node.nodeValue ?? "") {
      if (++scanned > 4096) return text ? text + "…" : "";
      if (/\s/.test(character)) { space = !!text; continue; }
      if (space) text += " ";
      space = false;
      text += character;
      if (text.length > limit) return text.slice(0, limit) + "…";
    }
  }
  return text;
}

/** Hit testing is independent of the number of paragraphs in expanded reasoning. */
function visibleAnchor(view: HTMLElement, body: HTMLElement, top: number): HTMLElement | undefined {
  const bounds = view.getBoundingClientRect();
  const x = bounds.left + bounds.width / 2;
  let clippedBlock: HTMLElement | undefined;
  let clippedRow: HTMLElement | undefined;
  // Prefer a block whose start is visible. Wrapping a preceding, clipped
  // paragraph can otherwise push the next visible message out of view.
  for (const offset of [Math.min(24, bounds.height / 4), bounds.height / 3, bounds.height * 2 / 3, Math.max(0, bounds.height - 8)]) {
    let first: HTMLElement | undefined;
    let firstTop = Infinity;
    for (const node of document.elementsFromPoint(x, top + offset)) {
      const anchor = node.closest<HTMLElement>(anchorSelector);
      if (!anchor || !body.contains(anchor)) continue;
      const anchorTop = anchor.getBoundingClientRect().top;
      if (anchorTop >= top - 0.5) {
        if (anchorTop < firstTop) { first = anchor; firstTop = anchorTop; }
      } else if (anchor.matches(rowSelector)) clippedRow ??= anchor;
      else clippedBlock ??= anchor;
    }
    if (first) return first;
  }
  return clippedBlock ?? clippedRow;
}
export const MESSAGE_SCROLLER_RAIL_LIMIT = 64;
const LATEST_LAYOUT_WINDOW_MS = 600;

/** Transcript viewport with live-edge following and message preview navigation. */
export function MessageScroller({ children, navigation, navigationActions, followOutput = true, isFollowingOutput, followThreshold = 56, onFollowChange, label, busy, transcriptId, viewportRef, viewportWidthScope, viewportClassName, contentClassName, viewportProps, className, ...props }: MessageScrollerProps) {
  const { locale } = useUi();
  const zh = locale !== "en";
  const viewport = useRef<HTMLDivElement>(null), content = useRef<HTMLDivElement>(null), rail = useRef<HTMLDivElement>(null);
  useChatViewportWidth(viewport, viewportWidthScope ?? null);
  const railFollowing = useRef(true);
  const readingAnchor = useRef<{ target: HTMLElement; offset: number; width: number } | null>(null);
  const following = useRef(true);
  const scrolling = useRef<"message" | "latest" | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const latestInput = useRef<AbortController | null>(null);
  const alignLatest = useCallback((view: HTMLDivElement) => {
    view.scrollTo({ top: view.scrollHeight, behavior: "instant" });
  }, []);
  const cancelLatest = useCallback(() => {
    if (scrolling.current !== "latest") return;
    scrolling.current = null;
    window.clearTimeout(timer.current);
    latestInput.current?.abort();
    latestInput.current = null;
  }, []);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [active, setActive] = useState(""), [preview, setPreview] = useState<string | null>(null);
  const [visibleIds, setVisibleIds] = useState<string[]>([]);
  const [previewOffset, setPreviewOffset] = useState(0);
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  const changeFollow = useCallback((next: boolean) => {
    if (following.current === next) return;
    // During history reading, native anchoring compensates for cold virtual
    // turns/images finishing layout above the viewport. Keep it disabled only
    // while our live-edge follower owns scrollTop.
    viewport.current?.style.setProperty("overflow-anchor", next ? "none" : "auto");
    following.current = next; onFollowChange?.(next);
  }, [onFollowChange]);
  const navigationCache = useRef<{ entries: Entry[]; rows: NavigationRow[]; rebuild: boolean; dirty: Set<HTMLElement> }>({ entries: [], rows: [], rebuild: true, dirty: new Set() });
  useLayoutEffect(() => {
    window.clearTimeout(timer.current);
    latestInput.current?.abort();
    latestInput.current = null;
    scrolling.current = null;
    readingAnchor.current = null;
    railFollowing.current = true;
    following.current = true;
    viewport.current?.style.removeProperty("overflow-anchor");
    navigationCache.current = { entries: [], rows: [], rebuild: true, dirty: new Set() };
    setPreview(null);
  }, [transcriptId]);
  const measure = useCallback(() => {
    const view = viewport.current, body = content.current;
    if (!view || !body) return;
    const bottomDistance = view.scrollHeight - view.scrollTop - view.clientHeight;
    const atOutput = isFollowingOutput?.(view) || (followOutput && following.current && bottomDistance <= 1);
    setAwayFromBottom(!atOutput && scrolling.current !== "latest" && bottomDistance > followThreshold);
    // Keep the native scrollbar draggable, fading only its thumb. This state
    // changes at the bottom boundary, not once per streamed token/scroll pixel.
    const scrollbarVisible = !atOutput && bottomDistance > 2 ? "true" : "false";
    if (view.dataset.scrollbarVisible !== scrollbarVisible) view.dataset.scrollbarVisible = scrollbarVisible;
    const viewportTop = view.getBoundingClientRect().top;
    const anchor = atOutput ? null : visibleAnchor(view, body, viewportTop);
    readingAnchor.current = anchor ? { target: anchor, width: view.clientWidth, offset: anchor.getBoundingClientRect().top - viewportTop } : null;
    if (navigation !== "rail") return;
    const cache = navigationCache.current;
    if (cache.rebuild || cache.dirty.size) {
    const previousRows = new Map(cache.rows.map(row => [row.target, row]));
    const targets = cache.rebuild ? Array.from(body.querySelectorAll<HTMLElement>(rowSelector)) : cache.rows.map(row => row.target);
    cache.rows = targets.map(target => {
      const previous = previousRows.get(target);
      if (previous && !cache.rebuild && !cache.dirty.has(target)) return previous;
      const role = target.dataset.messageRole ?? target.dataset.from ?? target.dataset.role;
      const eligible = role === "assistant" && target.dataset.messagePhase !== "commentary" && !target.closest(".yomni-agent-activity");
      return { target, id: target.dataset.messageId || target.id, role, eligible, excerpt: role === "user" || eligible ? previewText(target, role === "user" ? 72 : 160) : "" };
    });
    cache.rebuild = false;
    cache.dirty.clear();
    const previousDescriptions = new Map(cache.entries.map(entry => [entry.id, entry.description]));
    const next: Entry[] = [];
    for (let index = 0; index < cache.rows.length; index++) {
      const row = cache.rows[index]!;
      if (row.role === "user") {
        const id = row.id || String(index);
        next.push({ id, target: row.target, label: row.excerpt || (zh ? "用户消息" : "User message"), description: previousDescriptions.get(id) ?? "" });
      } else if (row.eligible && row.excerpt && next.length) {
        next[next.length - 1]!.description = row.excerpt;
      }
    }
    setEntries(old => old.length === next.length && old.every((item, index) => item.id === next[index]?.id && item.target === next[index]?.target && item.label === next[index]?.label && item.description === next[index]?.description) ? old : next);
    cache.entries = next;
    }
    const next = cache.entries;
    const distance = view.scrollHeight - view.scrollTop - view.clientHeight;
    // User anchors stay ordered even while virtualized turn bodies change height.
    // Search their current positions in O(log turns), not every paragraph/turn.
    const tops = new Map<number, number>();
    const topAt = (index: number) => {
      let value = tops.get(index);
      if (value === undefined) { value = next[index]!.target.getBoundingClientRect().top; tops.set(index, value); }
      return value;
    };
    const lowerBound = (position: number, inclusive = false) => {
      let low = 0, high = next.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (topAt(middle) < position || (inclusive && topAt(middle) === position)) low = middle + 1;
        else high = middle;
      }
      return low;
    };
    const center = viewportTop + view.clientHeight / 2;
    const firstVisible = Math.max(0, lowerBound(viewportTop, true) - 1);
    const visible = next.slice(firstVisible, lowerBound(viewportTop + view.clientHeight)).map(entry => entry.id);
    setVisibleIds(old => old.length === visible.length && old.every((id, index) => id === visible[index]) ? old : visible);
    let nearestIndex = Math.min(lowerBound(center), next.length - 1);
    if (nearestIndex > 0 && Math.abs(topAt(nearestIndex - 1) - center) <= Math.abs(topAt(nearestIndex) - center)) nearestIndex--;
    const nearest = view.scrollTop <= followThreshold ? next[0] : distance <= followThreshold ? next.at(-1) : next[nearestIndex];
    setActive(nearest?.id ?? "");
  }, [followOutput, followThreshold, isFollowingOutput, zh, navigation]);
  const settleLatest = useCallback((view: HTMLDivElement) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (scrolling.current !== "latest") return;
      cancelLatest();
      alignLatest(view);
      measure();
    }, LATEST_LAYOUT_WINDOW_MS);
  }, [alignLatest, cancelLatest, measure]);
  useEffect(() => {
    const view = viewport.current;
    if (!view || scrolling.current !== "latest") return;
    if (busy) window.clearTimeout(timer.current);
    else settleLatest(view);
  }, [busy, settleLatest]);
  useEffect(() => {
    const body = content.current, view = viewport.current;
    if (!body || !view) return;
    let frame = 0, timeout = 0;
    navigationCache.current.rebuild = true;
    const update = () => { if (frame || timeout) return; timeout = window.setTimeout(() => { timeout = 0; frame = requestAnimationFrame(() => { frame = 0;
      const anchor = readingAnchor.current;
      if (scrolling.current === "latest") {
        alignLatest(view);
      } else if ((!followOutput || !following.current) && anchor && !isFollowingOutput?.(view) && view.clientWidth !== anchor.width && body.contains(anchor.target)) {
        view.scrollTop += anchor.target.getBoundingClientRect().top - view.getBoundingClientRect().top - anchor.offset;
      } else if (followOutput && following.current && !scrolling.current) view.scrollTop = view.scrollHeight;
      measure();
    }); }, busy ? 150 : 0); };
    const resize = new ResizeObserver(update); resize.observe(body); resize.observe(view);
    const mutation = new MutationObserver(records => {
      const cache = navigationCache.current;
      if (navigation === "rail") for (const record of records) {
        const target = record.target.nodeType === Node.ELEMENT_NODE ? record.target as Element : record.target.parentElement;
        const row = target?.closest<HTMLElement>(rowSelector);
        if (row) cache.dirty.add(row);
        else if (record.type === "childList" && [...record.addedNodes, ...record.removedNodes].some(node => node.nodeType === Node.ELEMENT_NODE && ((node as Element).matches(rowSelector) || (node as Element).querySelector(rowSelector)))) cache.rebuild = true;
      }
      update();
    });
    mutation.observe(body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["data-message-id", "data-message-role", "data-message-phase", "data-slot", "data-from", "data-role"] });
    update();
    return () => { resize.disconnect(); mutation.disconnect(); cancelAnimationFrame(frame); window.clearTimeout(timeout); };
  }, [alignLatest, followOutput, isFollowingOutput, measure, busy, navigation]);
  useEffect(() => () => {
    window.clearTimeout(timer.current);
    latestInput.current?.abort();
  }, []);
  useEffect(() => {
    const ticks = rail.current;
    if (!ticks || !railFollowing.current) return;
    // The initial rail is inserted into a transcript that is still laying
    // out. Wait for its box instead of flushing the entire pane on commit.
    const initial = new ResizeObserver(() => {
      initial.disconnect();
      if (railFollowing.current) ticks.scrollTop = ticks.scrollHeight;
    });
    initial.observe(ticks);
    return () => initial.disconnect();
  }, [entries.length, navigation]);
  const scrollFrame = useRef(0);
  const scheduleMeasure = () => { if (!scrollFrame.current) scrollFrame.current = requestAnimationFrame(() => { scrollFrame.current = 0; measure(); }); };
  useEffect(() => () => cancelAnimationFrame(scrollFrame.current), []);
  const jump = (entry: Entry) => {
    const view = viewport.current; if (!view?.contains(entry.target)) return;
    cancelLatest();
    changeFollow(false); scrolling.current = "message"; setActive(entry.id); setPreview(entry.id);
    const rect = entry.target.getBoundingClientRect();
    view.scrollTo({ top: view.scrollTop + rect.top - view.getBoundingClientRect().top - 20, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    window.clearTimeout(timer.current); timer.current = window.setTimeout(() => { scrolling.current = null; measure(); }, 400);
  };
  const current = entries.find(entry => entry.id === preview);
  const previewAction = current && navigationActions?.get(current.id);
  const returnToBottom = () => {
    const view = viewport.current; if (!view) return;
    window.clearTimeout(timer.current);
    cancelLatest();
    scrolling.current = "latest";
    const input = new AbortController();
    latestInput.current = input;
    const options = { capture: true, signal: input.signal };
    window.addEventListener("pointerdown", cancelLatest, options);
    window.addEventListener("wheel", (event) => {
      if (event.deltaY < 0) cancelLatest();
    }, { ...options, passive: true });
    window.addEventListener("keydown", (event) => {
      if (["ArrowUp", "Home", "PageUp", "Enter"].includes(event.key) ||
        ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f"))
        cancelLatest();
    }, options);
    changeFollow(true);
    setPreview(null);
    alignLatest(view);
    // Nearby virtual rows can change height after the jump. Finish the explicit
    // navigation even when the caller owns ordinary streaming scroll behavior.
    if (!busy) settleLatest(view);
    measure();
    view.focus({ preventScroll: true });
  };
  const railEntries = entries;
  const hoveredIndex = railEntries.findIndex(entry => entry.id === preview);
  const showPreview = (entry: Entry, button: HTMLButtonElement) => {
    const view = viewport.current; if (!view?.contains(entry.target)) return;
    const bounds = button.getBoundingClientRect(), viewportBounds = view.getBoundingClientRect();
    setPreviewOffset(bounds.top + bounds.height / 2 - viewportBounds.top - viewportBounds.height / 2);
    setPreview(entry.id);
  };
  return <div {...props} className={cx("yomni-message-scroller", className)} data-navigation={navigation} data-share-viewport-width={viewportWidthScope ? "" : undefined}>
    <div {...viewportProps} ref={node => { viewport.current = node; if (typeof viewportRef === "function") viewportRef(node); else if (viewportRef) viewportRef.current = node; }} className={cx("yomni-message-scroller-viewport", viewportClassName)} aria-label={label ?? (zh ? "对话消息" : "Conversation")} tabIndex={0}
      onScroll={event => {
        const view = event.currentTarget;
        const end = view.scrollHeight - view.clientHeight;
        if (!scrolling.current) changeFollow(end - view.scrollTop <= followThreshold || !!isFollowingOutput?.(view));
        scheduleMeasure();
        viewportProps?.onScroll?.(event);
      }}
      onWheel={event => { if (event.deltaY < 0) { cancelLatest(); scrolling.current = null; changeFollow(false); } viewportProps?.onWheel?.(event); }}
      onTouchStart={event => { cancelLatest(); scrolling.current = null; changeFollow(false); viewportProps?.onTouchStart?.(event); }}
      onKeyDown={event => {
        if (["ArrowUp", "Home", "PageUp"].includes(event.key)) {
          cancelLatest();
          changeFollow(false);
        }
        viewportProps?.onKeyDown?.(event);
      }}>
      <div ref={content} className={cx("yomni-message-scroller-content", contentClassName)} role="log" aria-live={busy ? "off" : "polite"} aria-busy={busy}>{children}</div>
    </div>
    {awayFromBottom && <Tooltip content={zh ? "回到最新" : "Jump to latest"} side="right">
      <button type="button" className="yomni-message-scroller-bottom" data-busy={busy || undefined} aria-label={zh ? "回到最新" : "Jump to latest"} onClick={returnToBottom}>
        <ArrowDown className="yomni-message-scroller-bottom-arrow" size={14} aria-hidden="true" />
        <span className="yomni-message-scroller-bottom-signal" aria-hidden="true">
          {[0, 1, 2, 3, 4].map(index => <span key={index} style={{ "--yomni-signal-index": index } as CSSProperties} />)}
        </span>
      </button>
    </Tooltip>}
    {navigation === "rail" && entries.length >= (navigationActions ? 2 : 6) && <nav className="yomni-message-scroller-rail" aria-label={navigationActions ? (zh ? "回合导航" : "Turn navigation") : (zh ? "消息导航" : "Message navigation")} onMouseLeave={() => setPreview(null)} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setPreview(null);
    }}>
      <div ref={rail} className="yomni-message-scroller-ticks" style={{ "--yomni-rail-count": Math.min(railEntries.length, MESSAGE_SCROLLER_RAIL_LIMIT) } as CSSProperties}
        onWheel={event => { event.stopPropagation(); setPreview(null); }}
        onScroll={event => { const view = event.currentTarget; railFollowing.current = view.scrollHeight - view.scrollTop - view.clientHeight < 8; setPreview(null); }}>
      {railEntries.map((entry, index) => {
        const distance = hoveredIndex < 0 ? Infinity : Math.abs(index - hoveredIndex);
        const width = [20, 15, 11, 8, 6][distance] ?? 5;
        const action = navigationActions?.get(entry.id);
        return <button key={entry.id} type="button" style={{ "--yomni-rail-tick-width": `${width}px` } as CSSProperties} data-visible={visibleIds.includes(entry.id) || undefined} data-has-action={!!action || undefined} aria-label={`${zh ? "跳转到消息" : "Go to message"} ${index + 1}: ${entry.label}`} aria-keyshortcuts={action ? "Shift+Enter" : undefined} aria-current={active === entry.id ? "location" : undefined} onMouseEnter={event => showPreview(entry, event.currentTarget)} onFocus={event => showPreview(entry, event.currentTarget)} onClick={() => jump(entry)} onKeyDown={event => {
          if (action && event.shiftKey && event.key === "Enter") {
            event.preventDefault();
            action.onSelect();
          }
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const next = event.key === "ArrowDown" ? event.currentTarget.nextElementSibling : event.currentTarget.previousElementSibling;
            if (next instanceof HTMLButtonElement) next.focus();
          }
        }}><span /></button>;
      })}
      </div>
      {current && <div className="yomni-message-scroller-preview" data-action={!!previewAction || undefined} style={{ top: `clamp(72px, calc(50% + ${previewOffset}px), calc(100% - 72px))` }}>
        <strong>{current.label}</strong>
        {current.description && <p>{current.description}</p>}
        {previewAction && <button type="button" className="yomni-message-scroller-preview-action" onClick={previewAction.onSelect}>{previewAction.label}</button>}
      </div>}
    </nav>}
  </div>;
}
