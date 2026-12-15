"use client";
import { useState } from "react";
import { AgentResultLink } from "./agent-result-link.js";
import { ArrowUpRight, Check, Copy, Globe2 } from "./icons.js";
import { IconButton } from "./primitives.js";
import { useLabel } from "./provider.js";
import { Tooltip } from "./tooltip.js";

export function webPageHost(url?: string): string {
  try {
    const page = new URL(url ?? "");
    if (/^https?:$/.test(page.protocol) && !page.username && !page.password)
      return page.host.replace(/^www\./, "");
  } catch { /* Some engines return only the title. */ }
  return "";
}

// Compact consecutive navigation/weather fragments only in the preview. Keep
// the original paragraphs, expanded document and clipboard text unchanged.
function pageExcerpt(text: string) {
  return text.slice(0, 1600).replace(/(?:^[^\r\n]{1,24}\r?\n){3,}/gm,
    lines => lines.trim().split(/\r?\n/).join(" · ") + "\n");
}

export function AgentWebPage({ url, title, text, truncated, children }: {
  url?: string | undefined;
  title?: string | undefined;
  text?: string | undefined;
  truncated?: boolean | undefined;
  children?: React.ReactNode;
}) {
  const t = useLabel();
  const host = webPageHost(url);
  const [expanded, setExpanded] = useState(false);
  const [copy, setCopy] = useState<"idle" | "ok" | "error">("idle");
  const long = !!text && (text.length > 360 || text.split("\n", 7).length > 6);
  const copyLabel = copy === "ok" ? t("已复制", "Copied") : t("复制正文", "Copy text");
  const open = t("打开原文", "Open source");
  return <section className={`yomni-source-reader yomni-web-page yomni-agent-document${long ? " expandable" : ""}${expanded ? " expanded" : ""}`}>
    <header>
      <Globe2 size={14} aria-hidden="true" />
      <span dir="auto">{host || title || t("网页", "Web page")}</span>
      {truncated && <small>{t("内容已截断", "Truncated")}</small>}
      {text && <IconButton variant="quiet" size="small" aria-label={copyLabel} onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopy("ok");
          window.setTimeout(() => setCopy("idle"), 1400);
        } catch { setCopy("error"); }
      }}>{copy === "ok" ? <Check size={14}/> : <Copy size={14}/>}</IconButton>}
      {host && <Tooltip content={open}><span className="yomni-source-open">
        <AgentResultLink href={url} data-open-external="true" aria-label={open}><ArrowUpRight size={14}/></AgentResultLink>
      </span></Tooltip>}
    </header>
    <div>
      {title && host && title !== host && <strong dir="auto">{title}</strong>}
      {children}
      {text && <div className="yomni-agent-document-body" dir="auto">{expanded ? text : pageExcerpt(text)}</div>}
      {long && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? t("收起", "Collapse") : t("展开", "Expand")}
      </button>}
      {copy === "error" && <small role="status">{t("复制失败，请手动选择文本复制。", "Select the text to copy it manually.")}</small>}
    </div>
  </section>;
}
