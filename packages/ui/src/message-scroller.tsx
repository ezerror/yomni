"use client";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type Ref } from "react";
import { cx, useUi } from "./provider.js";
import { ArrowDown } from "lucide-react";

export interface MessageScrollerProps extends HTMLAttributes<HTMLDivElement> {
  navigation?: "rail" | undefined;
  followOutput?: boolean;
  followThreshold?: number;
  onFollowChange?: (following: boolean) => void;
  label?: string;
  busy?: boolean;
  viewportRef?: Ref<HTMLDivElement>;
  viewportClassName?: string;
  contentClassName?: string;
  viewportProps?: HTMLAttributes<HTMLDivElement>;
}
type Entry = { id: string; label: string; description: string; target: HTMLElement };
export const MESSAGE_SCROLLER_RAIL_LIMIT = 64;

/** Transcript viewport with live-edge following and message preview navigation. */
export function MessageScroller({ children, navigation, followOutput = true, followThreshold = 56, onFollowChange, label, busy, viewportRef, viewportClassName, contentClassName, viewportProps, className, ...props }: MessageScrollerProps) {
  const { locale } = useUi();
  const zh = locale !== "en";
  const viewport = useRef<HTMLDivElement>(null), content = useRef<HTMLDivElement>(null), rail = useRef<HTMLDivElement>(null);
  const railFollowing = useRef(true);
  const readingAnchor = useRef<{ target: HTMLElement; offset: number } | null>(null);
  const following = useRef(true), scrolling = useRef(false), timer = useRef<number | undefined>(undefined);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [active, setActive] = useState(""), [preview, setPreview] = useState<string | null>(null);
  const [visibleIds, setVisibleIds] = useState<string[]>([]);
  const [previewOffset, setPreviewOffset] = useState(0);
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  const changeFollow = useCallback((next: boolean) => {
    if (following.current === next) return;
    following.current = next; onFollowChange?.(next);
  }, [onFollowChange]);
  const navigationCache = useRef<{ entries: Entry[]; tops: number[]; bottom: number }>({ entries: [], tops: [], bottom: 0 });
  const measure = useCallback((rebuild = false) => {
    const view = viewport.current, body = content.current;
    if (!view || !body) return;
    setAwayFromBottom(view.scrollHeight - view.scrollTop - view.clientHeight > followThreshold);
    const viewportTop = view.getBoundingClientRect().top;
    const candidates = Array.from(body.querySelectorAll<HTMLElement>("[data-message-id], [data-slot=message], p, pre, .mu-tool-execution"));
    const anchor = candidates.find(node => { const rect = node.getBoundingClientRect(); return rect.top >= viewportTop && rect.top < viewportTop + view.clientHeight; })
      ?? candidates.find(node => node.getBoundingClientRect().bottom > viewportTop);
    readingAnchor.current = anchor ? { target: anchor, offset: anchor.getBoundingClientRect().top - viewportTop } : null;
    if (navigation !== "rail") return;
    if (rebuild) {
    const rows = Array.from(body.querySelectorAll<HTMLElement>("[data-message-id], [data-slot=message]"));
    const text = (row?: HTMLElement) => (row?.querySelector(".message-content, [data-slot=message-content]")?.textContent ?? row?.textContent ?? "").replace(/\s+/g, " ").trim();
    const role = (row: HTMLElement) => row.dataset.messageRole ?? row.dataset.from ?? row.dataset.role;
    const previousDescriptions = new Map(navigationCache.current.entries.map(entry => [entry.id, entry.description]));
    const next: Entry[] = [];
    for (let index = 0; index < rows.length; index++) {
      const target = rows[index]!;
      if (role(target) !== "user") continue;
      let response: HTMLElement | undefined;
      for (let cursor = index + 1; cursor < rows.length; cursor++) {
        const candidate = rows[cursor]!;
        if (role(candidate) === "user") break;
        if (role(candidate) === "assistant" && candidate.dataset.messagePhase !== "commentary" && !candidate.closest(".mu-agent-activity") && text(candidate)) response = candidate;
      }
      const excerpt = (value: string, limit: number) => value.length > limit ? value.slice(0, limit) + "…" : value;
      next.push({ id: target.dataset.messageId || target.id || String(index), target, label: excerpt(text(target), 72) || (zh ? "用户消息" : "User message"), description: response ? excerpt(text(response), 160) : previousDescriptions.get(target.dataset.messageId || target.id || String(index)) ?? "" });
    }
    setEntries(old => old.length === next.length && old.every((item, index) => item.target === next[index]?.target && item.label === next[index]?.label && item.description === next[index]?.description) ? old : next);
    const bounds = view.getBoundingClientRect();
    navigationCache.current = { entries: next, tops: next.map(entry => entry.target.getBoundingClientRect().top - bounds.top + view.scrollTop), bottom: view.scrollHeight };
    }
    const { entries: next, tops, bottom } = navigationCache.current;
    const distance = view.scrollHeight - view.scrollTop - view.clientHeight;
    const center = view.scrollTop + view.clientHeight / 2;
    const visible = next.filter((_, index) => tops[index]! < view.scrollTop + view.clientHeight && (tops[index + 1] ?? bottom) > view.scrollTop).map(entry => entry.id);
    setVisibleIds(old => old.length === visible.length && old.every((id, index) => id === visible[index]) ? old : visible);
    let nearestIndex = 0;
    for (let index = 1; index < tops.length; index++) if (Math.abs(tops[index]! - center) < Math.abs(tops[nearestIndex]! - center)) nearestIndex = index;
    const nearest = view.scrollTop <= followThreshold ? next[0] : distance <= followThreshold ? next.at(-1) : next[nearestIndex];
    setActive(nearest?.id ?? "");
  }, [followThreshold, zh, navigation]);
  useEffect(() => {
    const body = content.current, view = viewport.current;
    if (!body || !view) return;
    let frame = 0, timeout = 0;
    let previousWidth = view.clientWidth;
    const update = () => { if (frame || timeout) return; timeout = window.setTimeout(() => { timeout = 0; frame = requestAnimationFrame(() => { frame = 0;
      const widthChanged = view.clientWidth !== previousWidth;
      previousWidth = view.clientWidth;
      const anchor = readingAnchor.current;
      if (widthChanged && (!following.current || !busy) && anchor && body.contains(anchor.target)) {
        view.scrollTop += anchor.target.getBoundingClientRect().top - view.getBoundingClientRect().top - anchor.offset;
      } else if (followOutput && following.current && !scrolling.current) view.scrollTop = view.scrollHeight;
      measure(true);
    }); }, busy ? 150 : 0); };
    const resize = new ResizeObserver(update); resize.observe(body); resize.observe(view);
    const mutation = new MutationObserver(update); mutation.observe(body, { childList: true, subtree: true, characterData: true });
    update();
    return () => { resize.disconnect(); mutation.disconnect(); cancelAnimationFrame(frame); window.clearTimeout(timeout); };
  }, [followOutput, measure, busy]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (rail.current && railFollowing.current) rail.current.scrollTop = rail.current.scrollHeight;
  }, [entries.length, navigation]);
  const scrollFrame = useRef(0);
  const scheduleMeasure = () => { if (!scrollFrame.current) scrollFrame.current = requestAnimationFrame(() => { scrollFrame.current = 0; measure(); }); };
  useEffect(() => () => cancelAnimationFrame(scrollFrame.current), []);
  const jump = (entry: Entry) => {
    const view = viewport.current; if (!view) return;
    changeFollow(false); scrolling.current = true; setActive(entry.id); setPreview(entry.id);
    const rect = entry.target.getBoundingClientRect();
    view.scrollTo({ top: view.scrollTop + rect.top - view.getBoundingClientRect().top - 20, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    window.clearTimeout(timer.current); timer.current = window.setTimeout(() => { scrolling.current = false; measure(); }, 400);
  };
  const current = entries.find(entry => entry.id === preview);
  const returnToBottom = () => {
    const view = viewport.current; if (!view) return;
    window.clearTimeout(timer.current);
    scrolling.current = false;
    changeFollow(true);
    setPreview(null);
    view.scrollTo({ top: view.scrollHeight, behavior: "instant" });
    measure();
    view.focus({ preventScroll: true });
  };
  const railEntries = entries;
  const hoveredIndex = railEntries.findIndex(entry => entry.id === preview);
  const showPreview = (entry: Entry, button: HTMLButtonElement) => {
    const view = viewport.current; if (!view) return;
    const bounds = button.getBoundingClientRect(), viewportBounds = view.getBoundingClientRect();
    setPreviewOffset(bounds.top + bounds.height / 2 - viewportBounds.top - viewportBounds.height / 2);
    setPreview(entry.id);
  };
  return <div {...props} className={cx("mu-message-scroller", className)} data-navigation={navigation}>
    <div {...viewportProps} ref={node => { viewport.current = node; if (typeof viewportRef === "function") viewportRef(node); else if (viewportRef) viewportRef.current = node; }} className={cx("mu-message-scroller-viewport", viewportClassName)} aria-label={label ?? (zh ? "对话消息" : "Conversation")} tabIndex={0}
      onScroll={event => { const view = event.currentTarget; if (!scrolling.current) changeFollow(view.scrollHeight - view.scrollTop - view.clientHeight <= followThreshold); scheduleMeasure(); viewportProps?.onScroll?.(event); }}
      onWheel={event => { if (event.deltaY < 0) { scrolling.current = false; changeFollow(false); } viewportProps?.onWheel?.(event); }}
      onTouchStart={event => { scrolling.current = false; changeFollow(false); viewportProps?.onTouchStart?.(event); }}
      onKeyDown={event => { if (["ArrowUp", "Home", "PageUp"].includes(event.key)) changeFollow(false); viewportProps?.onKeyDown?.(event); }}>
      <div ref={content} className={cx("mu-message-scroller-content", contentClassName)} role="log" aria-live={busy ? "off" : "polite"} aria-busy={busy}>{children}</div>
    </div>
    {awayFromBottom && <button type="button" className="mu-message-scroller-bottom" data-busy={busy || undefined} aria-label={zh ? "回到最新" : "Jump to latest"} title={zh ? "回到最新" : "Jump to latest"} onClick={returnToBottom}>
      <ArrowDown className="mu-message-scroller-bottom-arrow" size={18} aria-hidden="true" />
      <span className="mu-message-scroller-bottom-signal" aria-hidden="true">
        {[0, 1, 2, 3, 4].map(index => <span key={index} style={{ "--mu-signal-index": index } as CSSProperties} />)}
      </span>
    </button>}
    {navigation === "rail" && entries.length > 5 && <nav className="mu-message-scroller-rail" aria-label={zh ? "消息导航" : "Message navigation"} onMouseLeave={() => setPreview(null)}>
      <div ref={rail} className="mu-message-scroller-ticks" style={{ "--mu-rail-count": Math.min(railEntries.length, MESSAGE_SCROLLER_RAIL_LIMIT) } as CSSProperties}
        onWheel={event => { event.stopPropagation(); setPreview(null); }}
        onScroll={event => { const view = event.currentTarget; railFollowing.current = view.scrollHeight - view.scrollTop - view.clientHeight < 8; setPreview(null); }}>
      {railEntries.map((entry, index) => {
        const distance = hoveredIndex < 0 ? Infinity : Math.abs(index - hoveredIndex);
        const width = [20, 15, 11, 8, 6][distance] ?? 5;
        return <button key={entry.id} type="button" style={{ "--mu-rail-tick-width": `${width}px` } as CSSProperties} data-visible={visibleIds.includes(entry.id) || undefined} aria-label={`${zh ? "跳转到消息" : "Go to message"} ${entries.length - railEntries.length + index + 1}: ${entry.label}`} aria-current={active === entry.id ? "location" : undefined} onMouseEnter={event => showPreview(entry, event.currentTarget)} onFocus={event => showPreview(entry, event.currentTarget)} onBlur={() => setPreview(null)} onClick={() => jump(entry)}><span /></button>;
      })}
      </div>
    </nav>}
    {navigation === "rail" && entries.length > 5 && current && <div className="mu-message-scroller-preview" style={{ top: `clamp(72px, calc(50% + ${previewOffset}px), calc(100% - 72px))` }}><strong>{current.label}</strong>{current.description && <p>{current.description}</p>}</div>}
  </div>;
}
