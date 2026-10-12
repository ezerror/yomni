import { Children, isValidElement, useState } from "react";
import { Check, Copy, Code2 } from "@modera/ui/icons";
import { useTranslation } from "react-i18next";
import { MermaidDiagram } from "./MermaidDiagram";
export function codeText(value: React.ReactNode): string {
  return Children.toArray(value)
    .map((child) =>
      isValidElement<{ children?: React.ReactNode }>(child)
        ? codeText(child.props.children)
        : typeof child === "string" || typeof child === "number"
          ? String(child)
          : "",
    )
    .join("");
}
export function MarkdownCode({ children }: { children?: React.ReactNode }) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const child = Children.toArray(children)[0];
  const props = isValidElement<{ className?: string; children?: unknown }>(
    child,
  )
    ? child.props
    : {};
  const language =
    props.className?.match(/(?:^|\s)language-(\S+)/)?.[1] || "text";
  const source = codeText(props.children as React.ReactNode);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(false);
  return (
    <div className="markdown-code">
      <div className="markdown-code-bar">
        <span>
          <Code2 size={13} />
          {language}
        </span>
        <button
          aria-label={zh ? "复制代码" : "Copy code"}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(source);
              setCopied(true);
              setError(false);
            } catch {
              setError(true);
            }
          }}
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}{" "}
          {error
            ? zh
              ? "复制失败"
              : "Copy failed"
            : copied
              ? zh
                ? "已复制"
                : "Copied"
              : zh
                ? "复制"
                : "Copy"}
        </button>
      </div>
      {language === "mermaid" ? (
        <MermaidDiagram
          source={source}
          sourceLabel={zh ? "图表源码" : "Diagram source"}
        >
          <pre>{children}</pre>
        </MermaidDiagram>
      ) : (
        <pre>{children}</pre>
      )}
    </div>
  );
}
export function MarkdownTable({ children }: { children?: React.ReactNode }) {
  return (
    <div className="markdown-table-scroll" tabIndex={0}>
      <table>{children}</table>
    </div>
  );
}
