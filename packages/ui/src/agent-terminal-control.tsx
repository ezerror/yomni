"use client";
import { Check, Clock, Terminal } from "./icons.js";

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => value == null ? "" : String(value);

/** Terminal control results are operation receipts, not a dump of process metadata. */
export function AgentTerminalControlResult({ name, value, input, zh = true }: { name: string; value: unknown; input?: unknown; zh?: boolean }) {
  if (!record(value)) return <pre className="yomni-terminal-control-output">{text(value)}</pre>;
  const args = record(input) ? input : {};
  const t = (cn: string, en: string) => zh ? cn : en;
  const receipt = (label: string) => <div className="yomni-terminal-receipt"><Check size={12} /><span>{label}</span></div>;
  const row = (label: string, content: React.ReactNode) => <div className="yomni-terminal-arg-row" key={label}><span className="yomni-terminal-arg-label">{label}</span><div className="yomni-terminal-arg-value">{content}</div></div>;
  const parameters = <div className="yomni-terminal-args">{name === "terminal_open" && (value.cwd ?? args.cwd) ? row(t("工作目录", "Working directory"), text(value.cwd ?? args.cwd)) : null}{["terminal_read", "terminal_wait"].includes(name) && ["waitMs", "timeoutMs", "idleMs"].map(key => typeof args[key] === "number" ? row(key === "waitMs" ? t("等待输出", "Wait for output") : key === "timeoutMs" ? t("超时时间", "Timeout") : t("空闲间隔", "Idle interval"), `${args[key]} ms`) : null)}</div>;
  if (name === "terminal_list") {
    const tabs = (Array.isArray(value.terminals) ? value.terminals : Array.isArray(value.tabs) ? value.tabs : []).filter(record);
    return <div className="yomni-terminal-control">{tabs.length ? tabs.map((tab, index) => <div className="yomni-terminal-tab" key={text(tab.tabId) || index}><Terminal size={13} /><div><strong>{text(tab.title) || t("终端", "Terminal")}</strong>{tab.cwd ? <small>{text(tab.cwd)}</small> : null}</div>{(tab.active === true || tab.isActive === true || (typeof tab.tabId === "string" && tab.tabId === value.activeTabId)) && <small>{t("当前", "Active")}</small>}{typeof tab.alive === "boolean" && <small>{tab.alive ? t("运行中", "Running") : t("已退出", "Exited")}</small>}</div>) : <div className="yomni-agent-empty"><Terminal size={14} />{t("没有打开的终端", "No open terminals")}</div>}</div>;
  }
  if (name === "terminal_send") return <div className="yomni-terminal-control">{parameters}{Array.isArray(args.keys) && args.keys.length ? row(t("按键", "Keys"), <code>{args.keys.join(" + ")}</code>) : typeof args.input === "string" ? row(t("输入", "Input"), <pre className="yomni-terminal-control-command"><span>› </span>{args.input}</pre>) : null}{receipt(t("输入已发送", "Input sent"))}</div>;
  if (name === "terminal_open") return <div className="yomni-terminal-control">{parameters}{receipt(t("终端已打开", "Terminal opened"))}</div>;
  if (name === "terminal_focus") return <div className="yomni-terminal-control">{parameters}{receipt(t("已切换到终端", "Terminal focused"))}</div>;
  if (name === "terminal_close") return receipt(t("终端已关闭", "Terminal closed"));
  if (name === "terminal_resize") return receipt(`${t("终端尺寸", "Terminal size")} ${text(value.cols ?? args.cols)} × ${text(value.rows ?? args.rows)}`);
  const output = text(value.text ?? value.output);
  return <div className="yomni-terminal-control">{parameters}{name === "terminal_wait" && <div className="yomni-terminal-receipt" data-tone={value.timedOut === true ? "warning" : "success"}><Clock size={12} /><span>{value.timedOut === true ? t("等待超时", "Wait timed out") : value.alive === false ? t("终端已退出", "Terminal exited") : t("终端已空闲", "Terminal idle")}</span>{typeof value.elapsedMs === "number" && <small>{value.elapsedMs} ms</small>}</div>}{value.lostOutput === true && <small>{t("较早输出已回收，显示当前可用内容", "Older output unavailable; showing remaining content")}</small>}{output ? <pre className="yomni-terminal-control-output">{output}</pre> : <small>{t("暂无新输出", "No new output")}</small>}</div>;
}


