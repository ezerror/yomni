import { useEffect, useState } from "react";
import type { Locale } from "@anypal/ui";

const formatted = new Map<string, string>();
const highlighted = new Map<string, string>();
let highlighter: Promise<{ codeToHtml: (code: string, options: { lang: string; theme: string }) => string }> | undefined;

async function prepare(code: string, dark: boolean) {
  let source = formatted.get(code);
  if (!source) {
    try {
      const [prettier, typescript, estree] = await Promise.all([import("prettier/standalone"), import("prettier/plugins/typescript"), import("prettier/plugins/estree")]);
      source = await prettier.format(code, { parser: "typescript", plugins: [typescript.default, estree.default], printWidth: 90, singleQuote: false });
    } catch { source = code; }
    formatted.set(code, source);
  }
  const cacheKey = `${dark ? "dark" : "light"}:${source}`;
  let html = highlighted.get(cacheKey);
  if (!html) {
    highlighter ??= Promise.all([import("shiki/core"), import("shiki/engine/javascript"), import("shiki/langs/tsx.mjs"), import("shiki/themes/github-light.mjs"), import("shiki/themes/github-dark.mjs")]).then(async ([core, engine, tsx, light, darkTheme]) => core.createHighlighterCore({ themes: [light.default, darkTheme.default], langs: [tsx.default], engine: engine.createJavaScriptRegexEngine() }));
    html = (await highlighter).codeToHtml(source, { lang: "tsx", theme: dark ? "github-dark" : "github-light" });
    highlighted.set(cacheKey, html);
  }
  return { source, html };
}

export default function CodeView({ code, dark, label, locale }: { code: string; dark: boolean; label: string; locale: Locale }) {
  const [result, setResult] = useState<{ source: string; html: string } | null>(null);
  const [copyStatus, setCopyStatus] = useState<"idle" | "done" | "error">("idle");
  useEffect(() => {
    let active = true;
    setResult(null);
    void prepare(code, dark).then((value) => { if (active) setResult(value); }).catch(() => { /* Raw source remains available. */ });
    return () => { active = false; };
  }, [code, dark]);
  async function copy() {
    try { await navigator.clipboard.writeText(result?.source ?? code); setCopyStatus("done"); setTimeout(() => setCopyStatus("idle"), 1600); }
    catch { setCopyStatus("error"); }
  }
  const en = locale === "en";
  const copyLabel = copyStatus === "done" ? en ? "Copied" : "已复制" : copyStatus === "error" ? en ? "Copy failed" : "复制失败" : en ? "Copy source" : "复制源码";
  return <section className="site-code-view" aria-label={label}><div className="site-code-toolbar"><span>{label}</span><button type="button" onClick={() => void copy()}>{copyLabel}</button></div><div className="site-highlight">{result ? <div dangerouslySetInnerHTML={{ __html: result.html }} /> : <pre><code>{code}</code></pre>}</div></section>;
}
