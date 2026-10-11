"use client";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Send, Square } from "lucide-react";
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
  const controls = !data.approval && (data.inputReady || data.canStop) ? <div className="mu-terminal-live-actions">{data.inputReady && <small>{t("交互式", "Interactive")}</small>}{data.canStop && <Button disabled={disabled} variant="quiet" onClick={() => void act("stop")}><Square size={10} />{t("终止", "Stop")}</Button>}</div> : null;
  const log = data.log;
  const statuses: Record<string, string> = { running: data.inputReady ? t("交互式 · 等待输入或命令完成", "Interactive · waiting for input or completion") : t("运行中", "Running"), completed: t("执行完成", "Completed"), timed_out: t("执行超时", "Timed out"), cancelled: data.stoppedBy === "user" ? t("用户已手动终止", "Stopped by user") : t("已取消", "Cancelled"), output_limit: t("输出超限，已停止", "Output limit"), failed: t("执行失败", "Failed") };
  return <section className="mu-agent-tool-view mu-agent-terminal">
    {controls && (headerTarget ? createPortal(controls, headerTarget) : controls)}
    {(data.command || data.description || data.output || data.status) && <AgentConsoleResult command={data.command} description={data.description} output={data.output} status={[statuses[data.status ?? ""] ?? data.status, data.pid && `PID ${data.pid}`, data.status !== "cancelled" && typeof data.exitCode === "number" && `${t("退出码", "Exit code")} ${data.exitCode}`].filter(Boolean).join(" · ")} />}
    {data.sessions?.map((session) => <AgentConsoleResult key={session.sessionId} command={session.command} status={`${session.sessionId} · ${session.status ?? ""}`} />)}
    {data.sessions?.length === 0 && <small>{t("没有后台任务", "No background jobs")}</small>}
    {data.logs?.map((item) => <div className="mu-terminal-identity" key={item.id}><code title={item.id}>{item.id.slice(0, 12)}</code><span>{item.path}</span></div>)}
    {data.logs?.length === 0 && <small>{t("暂无终端日志", "No terminal logs")}</small>}
    {data.logPath && !log && <small>{data.logPath}</small>}
    {!!data.inputCount && <small>{t("已发送输入", "Inputs sent")}: {data.inputCount}</small>}
    {data.expiresAt && <small>{t("运行期限", "Deadline")}: {new Date(data.expiresAt).toLocaleString()}</small>}
    {data.logTruncated && <small>{t("日志已达 4 MiB 上限，后续输出不再落盘；进程继续运行。", "Log truncated at 4 MiB; process continues.")}</small>}
    {data.unavailable && <small>{t("后台任务已不可用；显示启动时的记录。", "Background task unavailable; showing its launch snapshot.")}</small>}
    {data.truncated && <small>{t("输出已截断，仅保留开头和结尾。", "Output truncated to head and tail.")}</small>}
    {data.lostOutput && <small>{t("较早输出已回收，当前从可用位置继续。", "Older output was evicted; resumed at available offset.")}</small>}
    {data.approval && <p>{t("命令以当前用户权限运行，可访问项目外文件和网络；不是安全沙箱。", "Runs with your OS privileges, including files outside the project and network. Not sandboxed.")} {t("超时", "Timeout")}: {String(data.timeout ?? "—")} ms</p>}
    {data.inputReady && !data.approval && <form className="mu-agent-terminal-input" onSubmit={(event) => { event.preventDefault(); void act("input", input); }}><span className="mu-terminal-input-prompt" aria-hidden="true">›</span><Input label={t("终端输入", "Terminal input")} hideLabel maxLength={3999} disabled={disabled} value={input} onChange={setInput} onKeyDown={event => { if (event.key === "Enter" && event.nativeEvent.isComposing) event.preventDefault(); }} placeholder={t("输入内容并按回车键…", "Enter input and press Enter…")} /><Button type="submit" className="mu-terminal-send" aria-label={t("发送", "Send")} disabled={disabled}><Send size={15} /></Button></form>}

    {log && <section className="mu-agent-tool-view"><small>{log.path}</small>{log.open && <><AgentConsoleResult output={log.output || t("暂无输出", "No output")} /><small>{log.cursor}–{log.nextCursor} / {log.sizeBytes} {t("字节", "bytes")}</small></>}<Button disabled={disabled} onClick={() => void act("log-open")}>{log.open ? t("回到开头", "First page") : t("查看日志", "View log")}</Button>{log.open && <>{log.hasMore && <Button disabled={disabled} onClick={() => void act("log-next")}>{t("下一页", "Next page")}</Button>}<Button disabled={disabled} onClick={() => void act("log-close")}>{t("收起日志", "Hide log")}</Button></>}</section>}
    {(error || actionError) && <p role="alert">{error || actionError}</p>}
  </section>;
}
