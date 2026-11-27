"use client";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Send, Square } from "./icons.js";
import { useToolHeaderActions } from "./tool-execution.js";
import { Button, Input } from "./primitives.js";
import { AgentConsoleResult } from "./agent-tool-results.js";
import { useActivityInteraction } from "./execution-style.js";

export interface AgentTerminalData {
  stoppedBy?: "user" | "agent";
  command?: string; description?: string; cwd?: string; output?: string; status?: string; exitCode?: number; pid?: number;
  approval?: boolean; timeout?: number; inputReady?: boolean; inputCount?: number; canStop?: boolean;
  expiresAt?: number; logTruncated?: boolean; logError?: string; truncated?: boolean; unavailable?: boolean; lostOutput?: boolean;
  sessions?: { sessionId: string; command?: string; status?: string }[];
  logs?: { id: string; path: string }[];
  logPath?: string;
  log?: { path: string; open: boolean; cursor?: number; nextCursor?: number; sizeBytes?: number; output?: string; hasMore?: boolean };
}
export function AgentTerminal({ data, busy, error, locale = "zh", onAction }: { data: AgentTerminalData; busy?: boolean; error?: string; locale?: "zh" | "en"; onAction?: (action: string, value?: string) => Promise<boolean> }) {
  useActivityInteraction(!!data.inputReady && !data.approval && !!onAction);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState("");
  const locked = useRef(false);
  const t = (zh: string, en: string) => locale === "zh" ? zh : en;
  const disabled = busy || pending || !onAction;
  async function act(action: string, value?: string) {
    if (disabled || locked.current || data.approval) return;
    locked.current = true; setPending(true); setActionError("");
    try { if (await onAction?.(action, value)) { if (action === "input") setInput(""); } }
    catch (cause) { setActionError(cause instanceof Error ? cause.message : String(cause)); }
    finally { locked.current = false; setPending(false); }
  }
  const headerTarget = useToolHeaderActions();
  const awaiting = !!data.inputReady && !data.approval;
  const attention = awaiting ? <div className="yomni-terminal-attention" role="status"><span aria-hidden="true" />{t("等待输入", "Awaiting input")}</div> : undefined;
  const controls = !data.approval && data.canStop ? <div className="yomni-terminal-live-actions"><Button disabled={disabled} variant="quiet" onClick={() => void act("stop")}><Square size={10} fill="currentColor" />{t("终止", "Stop")}</Button></div> : null;
  const statuses: Record<string, string> = { running: data.inputReady ? t("等待输入", "Awaiting input") : t("运行中", "Running"), completed: t("执行完成", "Completed"), timed_out: t("执行超时", "Timed out"), cancelled: data.stoppedBy === "user" ? t("用户已手动终止", "Stopped by user") : t("已取消", "Cancelled"), output_limit: t("输出超限，已停止", "Output limit"), failed: t("执行失败", "Failed") };
  return <section className="yomni-agent-tool-view yomni-agent-terminal" data-awaiting-input={awaiting || undefined} data-status={data.status}>
    {controls && (headerTarget ? createPortal(controls, headerTarget) : controls)}
    {(data.command || data.description || data.output || data.status) && <AgentConsoleResult notice={attention} command={data.command} description={headerTarget ? undefined : data.description} output={data.output} followOutput={data.status === "running" && !data.approval} status={[!awaiting && !(headerTarget && data.status === "completed") && (statuses[data.status ?? ""] ?? data.status), !headerTarget && data.status !== "cancelled" && typeof data.exitCode === "number" && `${t("退出码", "Exit code")} ${data.exitCode}`].filter(Boolean).join(" · ")} />}
    {data.sessions?.map((session) => <AgentConsoleResult key={session.sessionId} command={session.command} status={statuses[session.status ?? ""] ?? session.status} />)}
    {data.sessions?.length === 0 && <small>{t("没有后台任务", "No background jobs")}</small>}
    {data.logs?.map((item) => <div className="yomni-terminal-identity" key={item.id}><span>{t("任务日志", "Task log")}</span></div>)}
    {data.logs?.length === 0 && <small>{t("暂无终端日志", "No terminal logs")}</small>}
    {!!data.inputCount && <small>{t("已发送输入", "Inputs sent")}: {data.inputCount}</small>}
    {data.expiresAt && <small>{t("运行期限", "Deadline")}: {new Date(data.expiresAt).toLocaleString()}</small>}
    {data.truncated && <small>{t("输出已截断，仅保留开头和结尾。", "Output truncated to head and tail.")}</small>}
    {data.lostOutput && <small>{t("较早输出已回收，当前从可用位置继续。", "Older output was evicted; resumed at available offset.")}</small>}
    {data.approval && <p>{t("命令以当前用户权限运行，可访问项目外文件和网络；不是安全沙箱。", "Runs with your OS privileges, including files outside the project and network. Not sandboxed.")} {t("超时", "Timeout")}: {String(data.timeout ?? "—")} ms</p>}
    {data.inputReady && !data.approval && <form className="yomni-agent-terminal-input" onSubmit={(event) => { event.preventDefault(); void act("input", input); }}><span className="yomni-terminal-input-prompt" aria-hidden="true">›</span><Input label={t("终端输入", "Terminal input")} hideLabel maxLength={3999} disabled={disabled} value={input} onChange={setInput} onKeyDown={event => { if (event.key === "Enter" && event.nativeEvent.isComposing) event.preventDefault(); }} placeholder={t("输入回复…", "Your response…")} /><small className="yomni-terminal-input-hint" aria-hidden="true">{t("Enter 发送", "Enter to send")}</small><Button type="submit" className="yomni-terminal-send" size="icon" title={t("发送输入 · Enter", "Send input · Enter")} aria-label={t("发送", "Send")} disabled={disabled}><Send size={15} /></Button></form>}

    {(error || actionError) && <p role="alert">{error || actionError}</p>}
  </section>;
}
