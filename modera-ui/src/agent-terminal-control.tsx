"use client";
import { Check, Clock, Terminal } from "lucide-react";

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => value == null ? "" : String(value);

/** Terminal control results are operation receipts, not a dump of process metadata. */
export function AgentTerminalControlResult({ name, value, input, zh = true }: { name: string; value: unknown; input?: unknown; zh?: boolean }) {
  if (!record(value)) return <pre className="mu-terminal-control-output">{text(value)}</pre>;
  const args = record(input) ? input : {};
  const t = (cn: string, en: string) => zh ? cn : en;
  const id = text(value.tabId ?? args.tabId);
  const receipt = (label: string) => <div className="mu-terminal-receipt"><Check size={12} /><span>{label}</span></div>;
  const shortId = id.length > 20 ? `${id.slice(0, 12)}…${id.slice(-6)}` : id;
  const row = (label: string, content: React.ReactNode) => <div className="mu-terminal-arg-row" key={label}><span className="mu-terminal-arg-label">{label}</span><div className="mu-terminal-arg-value">{content}</div></div>;
  const parameters = <div className="mu-terminal-args">{id && row(t("终端 ID", "Terminal ID"), <code title={id}>{shortId}</code>)}{name === "terminal_open" && (value.cwd ?? args.cwd) ? row(t("工作目录", "Working directory"), text(value.cwd ?? args.cwd)) : null}{["terminal_read", "terminal_wait"].includes(name) && ["waitMs", "timeoutMs", "idleMs"].map(key => typeof args[key] === "number" ? row(key === "waitMs" ? t("等待输出", "Wait for output") : key === "timeoutMs" ? t("超时时间", "Timeout") : t("空闲间隔", "Idle interval"), `${args[key]} ms`) : null)}</div>;
  if (name === "terminal_list") {
    const tabs = Array.isArray(value.terminals) ? value.terminals : Array.isArray(value.tabs) ? value.tabs : [];
    return <div className="mu-terminal-control">{tabs.length ? tabs.filter(record).map((tab, index) => <div className="mu-terminal-tab" key={text(tab.tabId) || index}><Terminal size={13} /><div><strong>{text(tab.title) || t("终端", "Terminal")}</strong>{tab.cwd ? <small>{text(tab.cwd)}</small> : null}</div>{(tab.active === true || tab.tabId === value.activeTabId) && <small>{t("当前", "Active")}</small>}<code title={text(tab.tabId)}>{text(tab.tabId).slice(0, 12)}</code></div>) : <small>{t("没有打开的终端", "No open terminals")}</small>}</div>;
  }
  if (name === "terminal_send") return <div className="mu-terminal-control">{parameters}{Array.isArray(args.keys) && args.keys.length ? row(t("按键", "Keys"), <code>{args.keys.join(" + ")}</code>) : typeof args.input === "string" ? row(t("输入", "Input"), <pre className="mu-terminal-control-command"><span>› </span>{args.input}</pre>) : null}{receipt(t("输入已发送", "Input sent"))}</div>;
  if (name === "terminal_open") return <div className="mu-terminal-control">{parameters}{receipt(t("终端已打开", "Terminal opened"))}</div>;
  if (name === "terminal_focus") return <div className="mu-terminal-control">{parameters}{receipt(t("已切换到终端", "Terminal focused"))}</div>;
  if (name === "terminal_close") return receipt(t("终端已关闭", "Terminal closed"));
  if (name === "terminal_resize") return receipt(`${t("终端尺寸", "Terminal size")} ${text(value.cols ?? args.cols)} × ${text(value.rows ?? args.rows)}`);
  const output = text(value.text ?? value.output);
  return <div className="mu-terminal-control">{parameters}{name === "terminal_wait" && <div className="mu-terminal-receipt" data-tone={value.timedOut === true ? "warning" : "success"}><Clock size={12} /><span>{value.timedOut === true ? t("等待超时", "Wait timed out") : value.alive === false ? t("终端已退出", "Terminal exited") : t("终端已空闲", "Terminal idle")}</span>{typeof value.elapsedMs === "number" && <small>{value.elapsedMs} ms</small>}</div>}{value.lostOutput === true && <small>{t("较早输出已回收，显示当前可用内容", "Older output unavailable; showing remaining content")}</small>}{output ? <pre className="mu-terminal-control-output">{output}</pre> : <small>{t("暂无新输出", "No new output")}</small>}</div>;
}


