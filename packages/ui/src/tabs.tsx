"use client";
import { createContext, useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, SelectedIconProvider } from "./icons.js";
import { cancelFrame, frame, motion, MotionConfig } from "motion/react";
import { cx, useUi, useUiMotion } from "./provider.js";

export type TabsVariant = "pill" | "segment" | "underline" | "quiet";
interface TabsContextValue { value: string; setValue: (value: string) => void; variant: TabsVariant; layoutId: string; baseId: string; }
const TabsContext = createContext<TabsContextValue | null>(null);
function useTabs() { const context = useContext(TabsContext); if (!context) throw new Error("Tabs components must be inside Tabs"); return context; }
const key = (value: string) => encodeURIComponent(value);

export interface TabsProps { stretch?: boolean; tone?: "accent" | "neutral"; size?: "small" | "medium" | "large"; defaultValue?: string; value?: string; onValueChange?: (value: string) => void; variant?: TabsVariant; children: ReactNode; className?: string; }
export function Tabs({ stretch = false, tone = "accent", size = "medium", defaultValue, value, onValueChange, variant = "pill", children, className }: TabsProps) {
  const [internal, setInternal] = useState(defaultValue ?? "");
  const id = useId();
  const { spring } = useUiMotion();
  const current = value ?? internal;
  const setValue = useCallback((next: string) => { if (value === undefined) setInternal(next); onValueChange?.(next); }, [value, onValueChange]);
  const context = useMemo(() => ({ value: current, setValue, variant, layoutId: `${id}-indicator`, baseId: id }), [current, setValue, variant, id]);
  return <MotionConfig transition={variant === "underline" ? spring(560, 47, 1) : spring(390, 40, 1)}><TabsContext.Provider value={context}><motion.div layoutRoot data-size={size} className={cx("yomni-tabs", `yomni-tabs-${variant}`, stretch && "yomni-tabs-stretch", tone === "neutral" && "yomni-tabs-neutral", className)}>{children}</motion.div></TabsContext.Provider></MotionConfig>;
}

export interface TabsListProps { children: ReactNode; className?: string; wrapperClassName?: string; "aria-label"?: string; }
export function TabsList({ children, className, wrapperClassName, "aria-label": label }: TabsListProps) {
  const { value, variant } = useTabs();
  const { locale } = useUi();
  const { reduced } = useUiMotion();
  const viewportRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const measureEdgesRef = useRef<(() => void) | undefined>(undefined);
  const [edges, setEdges] = useState({ overflow: false, left: false, right: false });
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const list = listRef.current;
    if (!viewport || !list) return;
    const measure = () => {
      const max = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
      const scrollLeft = viewport.scrollLeft;
      const next = { overflow: max > 1, left: scrollLeft > 1, right: scrollLeft < max - 1 };
      setEdges((previous) => {
        return previous.overflow === next.overflow && previous.left === next.left && previous.right === next.right ? previous : next;
      });
    };
    const scheduleMeasure = () => { frame.read(measure); };
    measureEdgesRef.current = scheduleMeasure;
    const observer = new ResizeObserver(scheduleMeasure);
    observer.observe(viewport);
    observer.observe(list);
    viewport.addEventListener("scroll", scheduleMeasure, { passive: true });
    scheduleMeasure();
    return () => {
      measureEdgesRef.current = undefined;
      cancelFrame(measure);
      observer.disconnect();
      viewport.removeEventListener("scroll", scheduleMeasure);
    };
  }, []);
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    let delta = 0;
    const reveal = () => viewport.scrollBy({ left: delta, behavior: reduced ? "instant" : "smooth" });
    const measure = () => {
      const active = listRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      if (!active) return;
      const bounds = viewport.getBoundingClientRect();
      const item = active.getBoundingClientRect();
      const max = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
      const scrollLeft = viewport.scrollLeft;
      const left = bounds.left + (scrollLeft > 1 ? 36 : 0);
      const right = bounds.right - (scrollLeft < max - 1 ? 36 : 0);
      delta = item.left < left ? item.left - left : item.right > right ? item.right - right : 0;
      if (delta) frame.update(reveal);
    };
    measureEdgesRef.current?.();
    frame.read(measure);
    return () => { cancelFrame(measure); cancelFrame(reveal); };
  }, [value, children, edges.overflow, reduced]);
  useLayoutEffect(() => {
    if (variant === "underline") return;
    const list = listRef.current;
    if (!list) return;
    const labels = Array.from(list.querySelectorAll<HTMLElement>("[data-tabs-label]"));
    const indicator = list.querySelector<HTMLElement>("[data-tabs-indicator]");
    const target = list.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (!indicator || !target) { labels.forEach((item) => { item.style.clipPath = "inset(0 100% 0 0)"; }); return; }
    let stable = 0;
    let frames = 0;
    let previous = { left: NaN, right: NaN };
    const sync = () => {
      const pill = (reduced ? target : indicator).getBoundingClientRect();
      const clips = labels.map((item) => {
        const bounds = item.getBoundingClientRect();
        const left = Math.max(0, Math.min(bounds.width, pill.left - bounds.left));
        const right = Math.max(0, Math.min(bounds.width, bounds.right - pill.right));
        return left + right >= bounds.width ? "inset(0 100% 0 0)" : `inset(0 ${right}px 0 ${left}px)`;
      });
      labels.forEach((item, index) => { if (item.style.clipPath !== clips[index]) item.style.clipPath = clips[index]!; });
      stable = Math.abs(pill.left - previous.left) < .01 && Math.abs(pill.right - previous.right) < .01 ? stable + 1 : 0;
      previous = { left: pill.left, right: pill.right };
      frames++;
      if (reduced || frames > 2 && stable >= 2 || frames > 90) cancelFrame(sync);
    };
    frame.postRender(sync, true);
    return () => cancelFrame(sync);
  }, [value, children, variant, reduced]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
    const tabs = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)') ?? []);
    if (!tabs.length) return;
    event.preventDefault();
    const at = tabs.findIndex((tab) => tab.getAttribute("aria-selected") === "true");
    const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (at + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
    tabs[next]?.focus({ preventScroll: true });
    tabs[next]?.click();
  };
  const scroll = (direction: number) => { const viewport = viewportRef.current; if (viewport) viewport.scrollBy({ left: direction * viewport.clientWidth * .8, behavior: reduced ? "instant" : "smooth" }); };
  return <div className={cx("yomni-tabs-nav", wrapperClassName)}>
    {edges.left && <button type="button" className="yomni-tabs-scroll-button yomni-tabs-scroll-left" aria-label={locale === "en" ? "Scroll tabs left" : "向左滚动标签"} onClick={() => scroll(-1)}><ChevronLeft size={15} /></button>}
    <div ref={viewportRef} className="yomni-tabs-scroll" style={edges.overflow ? { maskImage: `linear-gradient(to right, ${edges.left ? "transparent, black 36px" : "black, black 0px"}, ${edges.right ? "black calc(100% - 36px), transparent" : "black 100%"})` } : undefined} onFocusCapture={(event) => { const target = event.target; if (target instanceof HTMLElement && target.getAttribute("role") === "tab") { const viewport = viewportRef.current; if (!viewport) return; const frame = viewport.getBoundingClientRect(); const item = target.getBoundingClientRect(); const left = frame.left + (viewport.scrollLeft > 1 ? 36 : 0); const right = frame.right - (viewport.scrollLeft < viewport.scrollWidth - viewport.clientWidth - 1 ? 36 : 0); const delta = item.left < left ? item.left - left : item.right > right ? item.right - right : 0; if (delta) viewport.scrollBy({ left: delta, behavior: reduced ? "instant" : "smooth" }); } }}><div ref={listRef} role="tablist" aria-label={label} onKeyDown={onKeyDown} className={cx("yomni-tabs-list", className)}>{children}</div></div>
    {edges.right && <button type="button" className="yomni-tabs-scroll-button yomni-tabs-scroll-right" aria-label={locale === "en" ? "Scroll tabs right" : "向右滚动标签"} onClick={() => scroll(1)}><ChevronRight size={15} /></button>}
  </div>;
}

export interface TabsTriggerProps { value: string; children: ReactNode; count?: number; "aria-label"?: string; className?: string; indicatorClassName?: string; disabled?: boolean; }
export function TabsTrigger({ value, children, count, "aria-label": label, className, indicatorClassName, disabled }: TabsTriggerProps) {
  const context = useTabs();
  const active = context.value === value;
  const [initialClip] = useState(() => active ? "inset(0)" : "inset(0 100% 0 0)");
  return <SelectedIconProvider active={active}><div className="yomni-tabs-item">
    {active && <motion.span layout layoutId={context.layoutId} data-tabs-indicator="" className={cx("yomni-tabs-indicator", indicatorClassName)} aria-hidden="true" />}
    <button id={`${context.baseId}-tab-${key(value)}`} type="button" role="tab" aria-label={label} aria-selected={active} aria-controls={`${context.baseId}-panel-${key(value)}`} tabIndex={active ? 0 : -1} disabled={disabled} className={cx("yomni-tabs-trigger", className)} onClick={() => context.setValue(value)}>{children}{count !== undefined && <small className="yomni-tabs-count">{count}</small>}{context.variant !== "underline" && <span data-tabs-label="" aria-hidden="true" className="yomni-tabs-active-label" style={{ clipPath: initialClip }}>{children}{count !== undefined && <small className="yomni-tabs-count">{count}</small>}</span>}</button>
  </div></SelectedIconProvider>;
}

export interface TabsContentProps { value: string; children: ReactNode; className?: string; }
export function TabsContent({ value, children, className }: TabsContentProps) {
  const context = useTabs();
  return <div id={`${context.baseId}-panel-${key(value)}`} role="tabpanel" aria-labelledby={`${context.baseId}-tab-${key(value)}`} tabIndex={0} hidden={context.value !== value} className={cx("yomni-tabs-panel", className)}>{children}</div>;
}
