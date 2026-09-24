"use client";
import { useState, type ReactNode } from "react";
import { Brain, Check, ChevronDown, Clock3, LoaderCircle, Search, ShieldAlert, ShieldCheck, Wrench } from "lucide-react";
import { cx } from "./provider.js";

export type AgentActivityStatus = "running" | "complete" | "denied";
export function AgentActivity({ label, status, children, defaultOpen, className }: { label: string; status: AgentActivityStatus; children: ReactNode; defaultOpen?: boolean; className?: string }) {
  const [manual, setManual] = useState<boolean | null>(null);
  const open = manual ?? (defaultOpen ?? status === "running");
  return <section className={cx("mu-agent-activity", className)} data-status={status}><button type="button" className="mu-agent-activity-toggle" aria-expanded={open} onClick={() => setManual(!open)}>{status === "running" ? <LoaderCircle className="mu-agent-spin" size={15} /> : <Check size={15} />}<span>{label}</span><ChevronDown size={14} className={open ? "" : "mu-agent-collapsed"} /></button>{open && <div className="mu-agent-activity-body">{children}</div>}</section>;
}
export function AgentReasoning({ title, content, duration, tokens, running = false }: { title: string; content: ReactNode; duration?: string; tokens?: string; running?: boolean }) {
  const [manual, setManual] = useState<boolean | null>(null);
  const open = manual ?? running;
  return <section className="mu-agent-reasoning"><button type="button" aria-expanded={open} onClick={() => setManual(!open)}><Brain size={16} /><span>{title}</span>{duration && <small><Clock3 size={12} />{duration}{tokens && ` · ${tokens}`}</small>}<ChevronDown size={14} className={open ? "" : "mu-agent-collapsed"} /></button>{open && <div className="mu-agent-reasoning-content">{content}</div>}</section>;
}
export function AgentToolExecution({ title, subtitle, status, children, details, icon }: { title: string; subtitle?: string; status: AgentActivityStatus | "pending"; children?: ReactNode; details?: ReactNode; icon?: ReactNode }) {
  const [open, setOpen] = useState(true);
  const [detailsOpen, setDetailsOpen] = useState(false);
  return <section className="mu-agent-tool"><button type="button" className="mu-agent-tool-head" aria-expanded={open} onClick={() => setOpen(!open)}><span className="mu-agent-tool-icon">{icon ?? <Search size={19} />}</span><span className="mu-agent-tool-titles"><strong>{title}</strong>{subtitle && <small>{subtitle}</small>}</span><span className="mu-agent-tool-status">{status === "running" ? <LoaderCircle size={14} className="mu-agent-spin" /> : status === "complete" ? <Check size={14} /> : <Clock3 size={14} />}{status === "running" ? "执行中" : status === "complete" ? "已完成" : status === "denied" ? "已拒绝" : "待批准"}</span><ChevronDown size={14} className={open ? "" : "mu-agent-collapsed"} /></button>{open && <>{children && <div className="mu-agent-tool-body">{children}</div>}{details && <><button type="button" className="mu-agent-tool-details-toggle" aria-expanded={detailsOpen} onClick={() => setDetailsOpen(!detailsOpen)}><Wrench size={13} />调用详情</button>{detailsOpen && <pre className="mu-agent-tool-details">{details}</pre>}</>}</>}</section>;
}
export function AgentApproval({ title, description, onApprove, onDeny, status = "pending" }: { title: string; description: string; onApprove: () => void; onDeny: () => void; status?: "pending" | "approved" | "denied" }) {
  return <section className="mu-agent-approval" role="group" aria-label={title}><div className="mu-agent-approval-head"><ShieldCheck size={18} /><strong>{title}</strong></div><p>{description}</p>{status === "pending" ? <div className="mu-agent-approval-actions"><button type="button" onClick={onDeny}>拒绝</button><button type="button" onClick={onApprove}>允许执行</button></div> : <span className="mu-agent-approval-result">{status === "approved" ? "已批准" : "已拒绝"}</span>}</section>;
}
export function AgentToolApproval({ title, warning, tool, arguments: args, onApprove, onDeny, status = "pending" }: { title: string; warning: string; tool: string; arguments?: unknown; onApprove: () => void; onDeny: () => void; status?: "pending" | "approved" | "denied" }) {
  return <section className="mu-agent-tool-approval" role="region" aria-label={title}><header><ShieldAlert size={18} /><div><strong>{title}</strong><p>{warning}</p></div></header><div className="mu-agent-tool-approval-body"><label>工具</label><code>{tool}</code>{args !== undefined && <><label>参数</label><pre>{JSON.stringify(args, null, 2)}</pre></>}{status === "pending" ? <footer><button type="button" onClick={onDeny}>拒绝</button><button type="button" onClick={onApprove}>允许</button></footer> : <small>{status === "approved" ? "已允许执行" : "已拒绝"}</small>}</div></section>;
}
