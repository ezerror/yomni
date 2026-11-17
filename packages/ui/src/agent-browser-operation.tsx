"use client";
import { Camera, CheckCircle2, Code2, ExternalLink, Fingerprint, Globe2, Keyboard, Lock, MousePointerClick, Timer } from "./icons.js";
import { AgentBrowserResult } from "./agent-structured-result.js";
import { AgentResultLink } from "./agent-result-link.js";

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const string = (v: unknown) => v == null ? "" : String(v);
const short = (v: unknown) => string(v).length > 24 ? `${string(v).slice(0, 12)}…${string(v).slice(-6)}` : string(v);
const host = (url: string) => { try { return new URL(url).host; } catch { return url; } };

/** Structure and sizing follow Snow's BrowserToolCall; data follows Yomni's browser contract. */
export function AgentBrowserOperationResult({ name, input, value, zh }: { name: string; input?: unknown; value: unknown; zh: boolean }) {
  const args = record(input) ? input : {};
  const data = record(value) ? value : {};
  const t = (cn: string, en: string) => zh ? cn : en;
  const id = data.instanceId ?? args.instanceId;
  const url = string(data.url ?? args.url);
  const chip = id ? <span className="yomni-browser-instance" title={string(id)}><Fingerprint size={10} />{short(id)}</span> : null;
  const external = /^https?:\/\//.test(url) ? <AgentResultLink href={url} data-open-external="true" className="yomni-browser-external" aria-label={t("在系统浏览器打开", "Open in system browser")} title={t("在系统浏览器打开", "Open in system browser")}><ExternalLink size={11} /></AgentResultLink> : null;
  const page = url ? <div className="yomni-browser-page"><div className="yomni-browser-page-title"><Globe2 size={13} /><span title={string(data.title) || url}>{string(data.title) || host(url)}</span></div><div className="yomni-browser-page-row"><AgentResultLink href={url} title={url}>{host(url)}</AgentResultLink>{external}{chip}</div></div> : null;
  const address = args.url ? <div className="yomni-browser-address" title={string(args.url)}>{string(args.url).startsWith("https:") ? <Lock size={11} /> : <Globe2 size={11} />}<span>{string(args.url).match(/^\w+:\/\//)?.[0]}</span><code>{string(args.url).replace(/^\w+:\/\//, "")}</code></div> : null;
  const tag = (label: string) => <span className="yomni-browser-tag" key={label}>{label}</span>;
  const status = (label: string) => <div className="yomni-browser-status"><CheckCircle2 size={13} /><strong>{label}</strong>{chip}</div>;
  const targetValue = args.selector ?? args.ref ?? args.targetText ?? (name !== "browser_type" ? args.text : undefined);
  const TargetIcon = name === "browser_wait" ? Timer : name === "browser_type" || name === "browser_press_key" ? Keyboard : MousePointerClick;
  const target = targetValue ? <div className="yomni-browser-target"><TargetIcon size={12} /><code>{string(targetValue)}</code>{args.state ? tag(string(args.state)) : null}</div> : null;
  const tags = <div className="yomni-browser-tags">{typeof args.timeoutMs === "number" && tag(`${t("超时", "Timeout")}: ${args.timeoutMs} ms`)}{args.clear === true && tag(t("清空后输入", "Clear first"))}{args.submit === true && tag(t("提交", "Submit"))}</div>;
  let body;
  switch (name) {
    case "browser_create": body = <>{address}{status(t("浏览器标签已创建", "Browser tab created"))}</>; break;
    case "browser_navigate": body = <>{address}{tags}{page}</>; break;
    case "browser_close": body = status(t("标签已关闭", "Tab closed")); break;
    case "browser_focus": body = <>{status(t("已切换到标签", "Tab focused"))}{page}</>; break;
    case "browser_back": case "browser_forward": body = <>{status(name === "browser_back" ? t("已返回上一页", "Navigated back") : t("已前进到下一页", "Navigated forward"))}{page}</>; break;
    case "browser_evaluate": body = <><div className="yomni-browser-expression"><Code2 size={12} /><code>{string(args.expression)}</code></div><section className="yomni-browser-section"><small>{t("执行结果", "Result")}</small><pre>{JSON.stringify(value, null, 2) ?? string(value)}</pre></section></>; break;
    case "browser_type": body = <>{target}<div className="yomni-browser-typed"><small>{t("输入", "Input")}</small><code>{string(args.text)}</code></div>{tags}{typeof data.typed === "number" && status(`${t("已输入", "Typed")} ${data.typed} ${t("字符", "characters")}`)}{page}</>; break;
    case "browser_wait": body = <>{target}{typeof args.timeMs === "number" && <div className="yomni-browser-target"><Timer size={12} />{args.timeMs} ms</div>}{tags}{data.matched === true || data.waited === true ? status(data.matched ? t("等待条件已满足", "Condition matched") : t("等待结束", "Wait finished")) : null}{page}</>; break;
    case "browser_press_key": body = <><div className="yomni-browser-target"><Keyboard size={12} /><code>{string(args.key ?? data.pressed)}</code></div>{page}</>; break;
    case "browser_hover": case "browser_click": body = <>{target}{tags}{status(name === "browser_click" ? t("已点击目标元素", "Element clicked") : t("已移动到目标", "Target hovered"))}{page}</>; break;
    case "browser_select_option": body = <>{target}<div className="yomni-browser-tags">{(Array.isArray(data.values) ? data.values : Array.isArray(args.values) ? args.values : []).map(v => tag(string(v)))}</div>{page}</>; break;
    case "browser_upload_file": body = <>{target}<section className="yomni-browser-section"><small>{t("上传文件", "Uploaded files")}</small><pre>{Array.isArray(args.files) ? args.files.join("\n") : ""}</pre></section>{status(t("文件已上传", "Files uploaded"))}{page}</>; break;
    case "browser_screenshot": body = <><div className="yomni-browser-target"><Camera size={12} />{t("截图已生成", "Screenshot captured")}{tag(args.fullPage ? t("整个页面", "Full page") : t("当前视口", "Viewport"))}</div>{Array.isArray(data.images) && data.images.filter(record).map((image, i) => typeof image.data === "string" && /^image\//.test(string(image.mimeType)) ? <img className="yomni-browser-screenshot" key={i} alt={t("网页截图", "Page screenshot")} src={`data:${image.mimeType};base64,${image.data}`} /> : null)}{page}</>; break;
    case "browser_get_tab_content": body = <>{page}<AgentBrowserResult value={{ ...data, url: undefined, title: undefined }} zh={zh} /></>; break;
    case "browser_list": {
      const tabs = Array.isArray(value) ? value : Array.isArray(data.tabs) ? data.tabs : [];
      body = <div className="yomni-browser-tab-list">{tabs.length ? tabs.filter(record).map((tab, i) => <div key={string(tab.instanceId) || i} className="yomni-browser-tab-card" data-active={tab.active === true || tab.isActive === true}><span className="yomni-browser-tab-dot" /><Globe2 size={13} /><strong>{string(tab.title) || host(string(tab.url)) || t("浏览器标签", "Browser tab")}</strong>{(tab.active === true || tab.isActive === true) && tag(t("当前", "Active"))}<span title={string(tab.instanceId)}>{short(tab.instanceId)}</span></div>) : <small>{t("没有打开的标签", "No open tabs")}</small>}</div>;
      break;
    }
    case "browser_devtools": body = <>{page}<div className="yomni-browser-tags">{tag(string(args.action ?? "snapshot"))}{data.masked === true && tag(t("值已隐藏", "Values masked"))}</div><AgentBrowserResult value={record(value) ? { ...data, url: undefined, title: undefined } : value} input={input} zh={zh} /></>; break;
    default: body = <AgentBrowserResult value={value} input={input} zh={zh} />;
  }
  return <div className="yomni-browser-operation" data-operation={name}>{body}</div>;
}
