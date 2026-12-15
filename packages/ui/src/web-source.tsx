"use client";
import { Globe2 } from "./icons.js";
import { modelBrandAssets } from "./model-brand-assets.js";
import { ModelBrandIcon } from "./model-brand-icon.js";
import { webPageHost } from "./agent-web-page.js";

export function webSource(item: Record<string, unknown>) {
  const url = String(item.url ?? "");
  const domain = webPageHost(url);
  const href = domain ? new URL(url).href : "";
  const host = domain || String(item.source ?? "");
  const title = String(item.title || host || url);
  const brand = /(?:^|\.)(github|openai|anthropic|claude|notion|figma|deepseek)\.com$/i.exec(domain)?.[1]
    ?? (domain === "claude.ai" ? "claude" : undefined);
  const supplied = String(item.siteName || item.source || "").trim();
  const label = supplied && !/[./:]/.test(supplied) ? supplied
    : brand === "github" ? (/copilot/i.test(title + href) ? "GitHub Copilot" : "GitHub")
    : brand === "openai" ? (/codex/i.test(title + href) ? "Codex" : "OpenAI")
    : brand === "claude" || brand === "anthropic" ? (/claude/i.test(title + href) ? "Claude" : "Anthropic")
    : host || title;
  const icon = typeof item.icon === "string" && /^data:image\/(?:png|webp|jpeg|gif|x-icon|vnd.microsoft.icon);base64,/i.test(item.icon) ? item.icon : undefined;
  return { href, host, brand, icon, label, title, snippet: String(item.description || item.snippet || "") };
}

export function SourceMark({ source, size }: { source: ReturnType<typeof webSource>; size: number }) {
  if (source.icon) return <img width={size} height={size} src={source.icon} alt="" />;
  if (source.brand === "claude") return <img src={modelBrandAssets.claude} width={size} height={size} alt="" />;
  if (source.brand) return <ModelBrandIcon model={source.brand} size={size} />;
  return <Globe2 size={size - 2} aria-hidden />;
}

export function SourceStack({ items }: { items: readonly Record<string, unknown>[] }) {
  const seen = new Set<string>();
  const marks = [];
  for (const item of items) {
    const source = webSource(item);
    if (seen.has(source.host) || (!source.icon && !source.brand)) continue;
    seen.add(source.host);
    marks.push(<SourceMark key={source.host} source={source} size={15} />);
    if (marks.length === 3) break;
  }
  return marks.length ? <span className="yomni-source-stack" aria-hidden>{marks}</span> : null;
}
