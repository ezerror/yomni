"use client";
import { Camera, CheckCircle2, Code2, ArrowUpRight, ChevronDown, MousePointer2, Globe2, Keyboard, Lock, MousePointerClick, Timer } from "./icons.js";
import { useState } from "react";
import { Tooltip } from "./tooltip.js";
import { AgentBrowserResult } from "./agent-structured-result.js";
import { AgentResultLink } from "./agent-result-link.js";

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const string = (v: unknown) => v == null ? "" : String(v);
const host = (url: string) => { try { return new URL(url).host; } catch { return url; } };


export function AgentBrowserOperationResult({ name, input, value, zh }: { name: string; input?: unknown; value: unknown; zh: boolean }) {
  const args = record(input) ? input : {};
  const data = record(value) ? value : {};
  const t = (cn: string, en: string) => zh ? cn : en;
  const url = string(data.url ?? args.url);
  const [expanded, setExpanded] = useState(false);
  const snippet = [data.text, data.content, data.snippet, data.description].find((value): value is string => typeof value === "string" && !!value.trim())?.trim() ?? "";
  const excerpt = snippet.length > 240 ? snippet.slice(0, 240) + "…" : snippet;
  const external = /^https?:\/\//.test(url) ? <Tooltip content={t("在系统浏览器打开", "Open in system browser")}><span className="yomni-source-open"><AgentResultLink href={url} data-open-external="true" aria-label={t("在系统浏览器打开", "Open in system browser")}><ArrowUpRight size={14} /></AgentResultLink></span></Tooltip> : null;
  const page = url ? <section className="yomni-source-reader yomni-browser-page">
    <header><Globe2 size={13}/><span>{host(url)}</span>{external}</header>
    <div><strong>{string(data.title)||host(url)}</strong>
      {excerpt && <p dir="auto" className="yomni-browser-excerpt">{expanded ? snippet : excerpt}</p>}
      {snippet.length > 240 && <button type="button" className="yomni-reader-toggle" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>{expanded ? t("收起","Collapse") : t("展开全文","Show full text")}<ChevronDown size={12}/></button>}
    </div>
    <details>
      <summary><MousePointer2 size={13}/>{t("浏览记录","Browsing history")}<ChevronDown size={12}/></summary>
      {!!args.url && args.url !== url && <div><span>{t("打开","Opened")}</span>{string(args.url)}</div>}
      <div><span>{t("页面","Page")}</span>{url}</div>
      {typeof args.targetText === "string" && <div><span>{t("定位","Located")}</span>{args.targetText}</div>}
    </details>
  </section> : null;
  const address = !page&&args.url ? <div className="yomni-browser-address"><Globe2 size={11}/><code>{string(args.url)}</code></div>:null;
  const tag = (label: string) => <span className="yomni-browser-tag" key={label}>{label}</span>;
  const status = (label: string) => <div className="yomni-browser-status"><CheckCircle2 size={13} /><strong>{label}</strong></div>;
  const targetValue = args.selector ?? args.ref ?? args.targetText ?? (name !== "browser_type" ? args.text : undefined);
  const TargetIcon = name === "browser_wait" ? Timer : name === "browser_type" || name === "browser_press_key" ? Keyboard : MousePointerClick;
  const target = targetValue ? <div className="yomni-browser-target"><TargetIcon size={12} /><code>{string(targetValue)}</code>{args.state ? tag(string(args.state)) : null}</div> : null;
  const tags = <div className="yomni-browser-tags">{typeof args.timeoutMs === "number" && tag(`${t("超时", "Timeout")}: ${args.timeoutMs} ms`)}{args.clear === true && tag(t("清空后输入", "Clear first"))}{args.submit === true && tag(t("提交", "Submit"))}</div>;
  let body;
  switch (name) {
    case "browser_create": body = <>{address}{page}{!page && status(t("浏览器标签已创建", "Browser tab created"))}</>; break;
    case "browser_navigate": body = <>{address}{page}</>; break;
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
    case "browser_get_tab_content": {
      const elements = data.elements ?? data.nodes;
      body = <>{page}
        {!page ? <AgentBrowserResult value={value} zh={zh} /> : Array.isArray(elements) && elements.length > 0
          ? <AgentBrowserResult value={{ elements }} zh={zh} /> : null}
        {page && data.truncated === true && <small role="status">{t("页面内容已截断","Page content truncated")}</small>}
      </>;
      break;
    }
    case "browser_list": {
      const tabs = Array.isArray(value) ? value : Array.isArray(data.tabs) ? data.tabs : [];
      body = <div className="yomni-browser-tab-list">{tabs.length ? tabs.filter(record).map((tab, i) => <div key={string(tab.instanceId) || i} className="yomni-browser-tab-card" data-active={tab.active === true || tab.isActive === true}><span className="yomni-browser-tab-dot" /><Globe2 size={13} /><strong>{string(tab.title) || host(string(tab.url)) || t("浏览器标签", "Browser tab")}</strong>{(tab.active === true || tab.isActive === true) && tag(t("当前", "Active"))}</div>) : <small>{t("没有打开的标签", "No open tabs")}</small>}</div>;
      break;
    }
    case "browser_devtools": body = <>{page}<div className="yomni-browser-tags">{tag(string(args.action ?? "snapshot"))}{data.masked === true && tag(t("值已隐藏", "Values masked"))}</div><AgentBrowserResult value={record(value) ? { ...data, url: undefined, title: undefined } : value} input={input} zh={zh} /></>; break;
    default: body = <AgentBrowserResult value={value} input={input} zh={zh} />;
  }
  return <div className="yomni-browser-operation" data-operation={name}>{body}</div>;
}
