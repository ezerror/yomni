"use client";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type Ref } from "react";
import { Brain, ListChecks, ChevronRight, Check, ChevronDown, Clock3, LoaderCircle, ShieldAlert, ShieldCheck, Circle, Wrench, Search, MessageSquare, AlertCircle } from "./icons.js";
import { cx, useLabel, useUi, useUiMotion } from "./provider.js";
import { AnimatePresence, motion } from "motion/react";
import type { ExecutionStyle } from "./appearance.js";
import { ActivityInteractionContext, ExecutionStyleContext, isLiveTerminalReading, useActivityInteraction, useExecutionStyle } from "./execution-style.js";
import { DecisionSurface } from "./decision-surface.js";
import { AgentDisclosure } from "./agent-disclosure.js";
import { ToolExecution } from "./tool-execution.js";
import { Button } from "./primitives.js";
import { Tooltip } from "./tooltip.js";

export type AgentActivityStatus = "running" | "complete" | "denied" | "failed" | "waiting";
export interface AgentActivityItem {
  id: string;
  kind: "step" | "reasoning" | "search" | "tool" | "message" | "approval";
  title: string;
  status?: "pending" | "running" | "complete" | "failed" | "waiting";
  detail?: string;
  meta?: ReactNode;
  icon?: ReactNode;
  content?: ReactNode;
  /** Keep the activity open and avoid auto-scrolling while the user operates it. */
  interactive?: boolean;
  /** Content already includes its own accessible heading, e.g. ToolExecution. */
  embedded?: boolean;
}
export interface AgentActivityProps {
  label: string;
  status: AgentActivityStatus;
  summary?: string | undefined;
  expandedActions?: ReactNode;
  failedToolCount?: number;
  onInspectFailedTools?: (anchor: HTMLButtonElement) => void;
  children?: ReactNode;
  items?: readonly AgentActivityItem[];
  variant?: ExecutionStyle;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** A header or nested disclosure was explicitly used. Automatic state changes use onOpenChange. */
  onUserOpenChange?: (open: boolean) => void;
  collapseOnComplete?: boolean;
  maxHeight?: number;
  className?: string;
}
export function AgentActivity({ label, status, summary, expandedActions, failedToolCount = 0, onInspectFailedTools, children, items, variant, defaultOpen, open: controlledOpen, onOpenChange, onUserOpenChange, collapseOnComplete, maxHeight = 280, className }: AgentActivityProps) {
  const style = useExecutionStyle(variant);
  const { appearance, locale } = useUi();
  const bounded = appearance.executionOverflow === "scroll";
  const { reduced, speed } = useUiMotion();
  const [manual, setManual] = useState<boolean | null>(null);
  const [interactions, setInteractions] = useState<ReadonlySet<string>>(() => new Set());
  const registerInteraction = useCallback((id: string, waiting: boolean) => setInteractions(current => {
    if (current.has(id) === waiting) return current;
    const next = new Set(current);
    if (waiting) next.add(id); else next.delete(id);
    return next;
  }), []);
  const previous = useRef(status);
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const scrollMotion = useRef<{ stop: () => void } | null>(null);
  const [capped, setCapped] = useState(false);
  const id = useId();
  const waiting = status === "waiting" || interactions.size > 0 || !!items?.some(item => item.interactive);
  const expanded = waiting || (controlledOpen ?? manual ?? defaultOpen ?? status === "running");
  const setOpen = (value: boolean) => { setManual(value); onOpenChange?.(value); };
  useEffect(() => {
    if (manual === null && previous.current === "running" && status === "complete" && (collapseOnComplete ?? true)) setOpen(false);
    previous.current = status;
  }, [status, collapseOnComplete, style, manual]);
  useEffect(() => {
    const node = content.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const view = viewport.current;
      setCapped(bounded && !waiting && node.offsetHeight > maxHeight);
      if (!view || !bounded || !follow.current || waiting || status !== "running") return;
      scrollMotion.current?.stop();
      const target = Math.max(0, view.scrollHeight - view.clientHeight);
      view.scrollTop = target;
      scrollMotion.current = null;
    });
    observer.observe(node);
    return () => { observer.disconnect(); scrollMotion.current?.stop(); scrollMotion.current = null; };
  }, [waiting, status, expanded, reduced, speed, maxHeight, style, bounded]);
  const live = status === "running";
  const inspect = !expanded && failedToolCount > 0 ? onInspectFailedTools : undefined;
  const inspectLabel = locale === "en" ? "Jump to first failed tool" : "跳到首个失败工具";
  function keepOpenForReview() {
    setManual(true);
    onUserOpenChange?.(true);
    follow.current = false;
    scrollMotion.current?.stop();
    scrollMotion.current = null;
  }
  function retainReading(event: { target: EventTarget; deltaY?: number; key?: string }) {
    if (live && manual !== true && isLiveTerminalReading(event)) keepOpenForReview();
  }
  return <ExecutionStyleContext.Provider value={style}><ActivityInteractionContext.Provider value={registerInteraction}><section className={cx("yomni-agent-activity", className)} data-variant={style} data-status={status} onClickCapture={event => {
    const target = (event.target as Element).closest("[data-activity-review], .yomni-agent-reasoning > button, .yomni-tool-execution-summary, summary");
    if (target) keepOpenForReview();
  }} onWheelCapture={retainReading} onKeyDownCapture={retainReading}>
    <div className="yomni-agent-activity-heading" data-inspect={inspect ? "" : undefined}>
      <button type="button" className="yomni-agent-activity-toggle" aria-expanded={expanded} aria-controls={id} onClick={() => {
        if (waiting) return;
        setOpen(!expanded);
        onUserOpenChange?.(!expanded);
      }} aria-disabled={waiting}>
        {live ? <LoaderCircle className="yomni-agent-spin" size={15} /> : status === "complete" ? <Check size={15} /> : status === "waiting" ? <Clock3 size={15} /> : <AlertCircle size={15} />}
        <span data-activity-running={(live && !waiting) || undefined}>{label}</span>
        {summary && <small className="yomni-agent-activity-summary">{summary}</small>}
        {!expanded && !inspect && <AgentToolFailureCount count={failedToolCount} />}
        <ChevronDown size={14} className={expanded ? "" : "yomni-agent-collapsed"} />
      </button>
      {expanded && expandedActions}
      {inspect && (
        <Tooltip content={inspectLabel}>
          <Button variant="ghost" size="small" className="yomni-agent-inspect-failures" aria-label={`${inspectLabel} (${toolFailureLabel(failedToolCount, locale)})`} onClick={(event) => {
            follow.current = false;
            scrollMotion.current?.stop();
            scrollMotion.current = null;
            setOpen(true);
            inspect(event.currentTarget);
          }}>
            <AgentToolFailureCount count={failedToolCount} />
          </Button>
        </Tooltip>
      )}
    </div>
    <AgentDisclosure open={expanded} id={id}><div ref={viewport} className="yomni-agent-activity-viewport yomni-scroll-area" data-capped={capped || undefined} data-overflow={bounded && !waiting ? "scroll" : "expanded"} style={{ maxHeight: !bounded || waiting ? undefined : maxHeight }} onWheel={event => { if (event.deltaY < 0) { scrollMotion.current?.stop(); scrollMotion.current = null; follow.current = false; } }} onScroll={() => { const node = viewport.current; if (node && !scrollMotion.current) follow.current = node.scrollHeight - node.clientHeight - node.scrollTop < 24; }}>
      <div ref={content} className="yomni-agent-activity-body">{items && <div role="list" className="yomni-agent-activity-items"><AnimatePresence initial={false}>{items.map(item => <AgentActivityRow key={item.id} item={item} />)}</AnimatePresence></div>}{children}</div>
    </div></AgentDisclosure>
  </section></ActivityInteractionContext.Provider></ExecutionStyleContext.Provider>;
}
function toolFailureLabel(count: number, locale: string) {
  return locale === "en" ? `${count} ${count === 1 ? "tool" : "tools"} failed` : `${count} 个工具失败`;
}

export function AgentToolFailureCount({ count }: { count: number }) {
  const { locale } = useUi();
  if (count < 1) return null;
  return <span className="yomni-agent-tool-failure-count">
    {toolFailureLabel(count, locale)}
  </span>;
}

export function AgentActivityRow({ item }: { item: AgentActivityItem }) {
  const { reduced, duration } = useUiMotion();
  const Icon = item.kind === "reasoning" ? Brain : item.kind === "search" ? Search : item.kind === "message" ? MessageSquare : item.kind === "approval" ? ShieldCheck : Wrench;
  return <motion.div initial={reduced || item.embedded ? false : { opacity: 0 }} animate={{ opacity: 1 }} exit={item.embedded ? undefined : { opacity: 0 }} transition={{ duration: reduced ? 0 : duration(.18) }} role="listitem" className="yomni-agent-activity-row" data-kind={item.kind} data-status={item.status ?? "complete"} data-embedded={item.embedded || undefined}>
    {!item.embedded && <div className="yomni-agent-activity-row-head"><span className="yomni-agent-activity-row-icon" aria-hidden="true">{item.icon ?? (item.status === "running" ? <LoaderCircle size={16} className="yomni-agent-spin" /> : item.kind === "step" ? item.status === "pending" ? <Circle size={14} /> : <Check size={16} /> : <Icon size={16} />)}</span><span className="yomni-agent-activity-row-title">{item.title}</span>{item.detail && <code>{item.detail}</code>}{item.meta && <small>{item.meta}</small>}</div>}
    {item.content && <div className="yomni-agent-activity-row-content">{item.content}</div>}
  </motion.div>;
}
export function AgentReasoning({
  title, content, preview, duration, tokens, running = false, variant, defaultOpen,
  open: controlledOpen, onOpenChange,
}: {
  title: string;
  content: ReactNode;
  preview?: string | undefined;
  duration?: string;
  tokens?: string;
  running?: boolean;
  variant?: ExecutionStyle;
  defaultOpen?: boolean | undefined;
  open?: boolean | undefined;
  onOpenChange?: (open: boolean) => void;
}) {
  const [manual, setManual] = useState<boolean | null>(null);
  const style = useExecutionStyle(variant);
  const open = controlledOpen ?? manual ?? defaultOpen ?? (running && !preview);
  const id = useId();
  const toggle = () => {
    if (controlledOpen === undefined) setManual(!open);
    onOpenChange?.(!open);
  };
  return (
    <section className="yomni-agent-reasoning" data-variant={style}>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={toggle}>
        <Brain size={14} aria-hidden="true" />
        <span data-activity-running={running || undefined}>{title}</span>
        {running && !open && preview && (
          <span className="yomni-agent-reasoning-preview" dir="auto">{preview}</span>
        )}
        {(duration || tokens) && <small>{duration && <><Clock3 size={12} />{duration}</>}{duration && tokens && " · "}{tokens}</small>}
        <ChevronRight size={12} className="yomni-agent-tool-group-chevron" aria-hidden="true" />
      </button>
      <AgentDisclosure open={open} id={id} unmountOnClose>
        <div className="yomni-agent-reasoning-content">{content}</div>
      </AgentDisclosure>
    </section>
  );
}
/** Compatibility composition using the same execution shell as plugin results. */
export function AgentToolExecution({ title, subtitle, status, children, details, icon, variant }: { title: string; subtitle?: string; status: AgentActivityStatus | "pending"; children?: ReactNode; details?: ReactNode; icon?: ReactNode; variant?: ExecutionStyle }) {
  return <ToolExecution name={title} title={title} target={subtitle} state={status === "complete" ? "done" : status === "denied" ? "interrupted" : status === "failed" ? "failed" : "running"} awaitingInput={status === "pending" || status === "waiting"} variant={variant} icon={icon} input={details} defaultOpen>{children}</ToolExecution>;
}
export function AgentApproval({ title, description, onApprove, onDeny, status = "pending", variant }: { title: string; description: string; onApprove: () => void; onDeny: () => void; status?: "pending" | "approved" | "denied"; variant?: ExecutionStyle }) {
  useActivityInteraction(status === "pending");
  const style = useExecutionStyle(variant);
  const t = useLabel();
  if (status !== "pending") return null;
  return <section className="yomni-agent-approval" data-variant={style} role="group" aria-label={title}><div className="yomni-agent-approval-head"><ShieldCheck size={18} /><strong>{title}</strong></div><p>{description}</p><div className="yomni-agent-approval-actions"><Button variant="secondary" onClick={onDeny}>{t("拒绝", "Deny")}</Button><Button onClick={onApprove}>{t("允许执行", "Allow")}</Button></div></section>;
}
export function AgentToolApproval({ title, warning, tool, arguments: args, onApprove, onDeny, status = "pending", variant, children, busy, onAlwaysApprove, alwaysLabel, rememberHint, contextLabel, regionRef }: { title: string; warning: string; tool: string; arguments?: unknown; onApprove: () => void; onDeny: () => void; status?: "pending" | "approved" | "denied"; variant?: ExecutionStyle; children?: ReactNode; busy?: boolean; onAlwaysApprove?: () => void; alwaysLabel?: string; rememberHint?: string; contextLabel?: string; regionRef?: Ref<HTMLElement> }) {
  useActivityInteraction(status === "pending");
  const style = useExecutionStyle(variant);
  const t = useLabel();
  if (status !== "pending") return null;
  const alwaysButton = <Button disabled={busy} variant="outline" onClick={onAlwaysApprove}>{alwaysLabel??t("确认始终允许","Always allow")}</Button>;
  return <DecisionSurface kind="approval" title={title} summary={tool} pages={contextLabel && <span className="yomni-decision-context">{contextLabel}</span>}>
    <section ref={regionRef} className="yomni-agent-tool-approval" data-variant={style} role="region" aria-label={title}>
      <div className="yomni-agent-tool-approval-body yomni-decision-scroll">
        <h3>{tool}</h3>
        {warning&&<p className="yomni-decision-warning">{warning}</p>}
        {args!==undefined&&<pre>{JSON.stringify(args,null,2)}</pre>}
        {children}
      </div>
      <footer>
       <Button disabled={busy} variant="quiet" onClick={onDeny}>{t("拒绝","Deny")}</Button>
       <span style={{flex:1}}/>
       {onAlwaysApprove && (rememberHint ? <Tooltip content={rememberHint}>{alwaysButton}</Tooltip> : alwaysButton)}
       <Button variant="primary" disabled={busy} onClick={onApprove}>{t("允许一次","Allow once")}</Button>
      </footer>
    </section>
  </DecisionSurface>;
}

export function AgentToolGroup({
  summary,
  running = false,
  awaitingDecision = false,
  icon,
  open,
  onOpenChange,
  children,
}: {
  summary: string;
  running?: boolean;
  awaitingDecision?: boolean;
  icon?: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="yomni-agent-tool-group" data-awaiting-decision={awaitingDecision || undefined}>
      {!awaitingDecision && (
        <Button
          size="small"
          variant="quiet"
          className="yomni-agent-tool-group-toggle"
          data-activity-review
          aria-expanded={open}
          aria-controls={id}
          onClick={() => onOpenChange(!open)}
        >
          {icon ?? (
            <ListChecks size={14} className="yomni-agent-tool-group-icon" aria-hidden="true" />
          )}
          <span className="yomni-agent-tool-group-label" dir="auto" data-activity-running={running || undefined}>{summary}</span>
          <ChevronRight size={12} className="yomni-agent-tool-group-chevron" aria-hidden="true" />
        </Button>
      )}
      <AgentDisclosure open={awaitingDecision || open} id={id}>
        <div className="yomni-agent-tool-list">{children}</div>
      </AgentDisclosure>
    </div>
  );
}
