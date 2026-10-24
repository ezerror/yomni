import { Children, isValidElement, useState, type ReactNode } from "react";
import { Check, Code2, Copy } from "./icons.js";

export function codeText(value: ReactNode): string {
  return Children.toArray(value)
    .map((child) =>
      isValidElement<{ children?: ReactNode }>(child)
        ? codeText(child.props.children)
        : typeof child === "string" || typeof child === "number"
          ? String(child)
          : "",
    )
    .join("");
}

export type MarkdownCodeLabels = {
  copy: string;
  copied: string;
  copyFailed: string;
  diagramSource: string;
};

export const defaultMarkdownCodeLabels: MarkdownCodeLabels = {
  copy: "Copy",
  copied: "Copied",
  copyFailed: "Copy failed",
  diagramSource: "Diagram source",
};

export function MarkdownCode({
  children,
  copyCode,
  renderDiagram,
  labels = defaultMarkdownCodeLabels,
}: {
  children?: ReactNode;
  copyCode?: (source: string) => Promise<void>;
  renderDiagram?: (source: string, sourceLabel: string, fallback: ReactNode) => ReactNode;
  labels?: MarkdownCodeLabels;
}) {
  const child = Children.toArray(children)[0];
  const props = isValidElement<{ className?: string; children?: ReactNode }>(child)
    ? child.props
    : {};
  const language = props.className?.match(/(?:^|\s)language-(\S+)/)?.[1] || "text";
  const source = codeText(props.children);
  const [status, setStatus] = useState<"idle" | "copied" | "error">("idle");
  const fallback = <pre>{children}</pre>;
  return (
    <div className="markdown-code">
      <div className="markdown-code-bar">
        <span><Code2 size={13} />{language}</span>
        {copyCode && (
          <button
            type="button"
            aria-label={labels.copy}
            onClick={async () => {
              try {
                await copyCode(source);
                setStatus("copied");
              } catch {
                setStatus("error");
              }
            }}
          >
            {status === "copied" ? <Check size={12} /> : <Copy size={12} />}
            {status === "copied"
              ? labels.copied
              : status === "error"
                ? labels.copyFailed
                : labels.copy}
          </button>
        )}
      </div>
      {language === "mermaid" && renderDiagram
        ? renderDiagram(source, labels.diagramSource, fallback)
        : fallback}
    </div>
  );
}

export function MarkdownTable({ children }: { children?: ReactNode }) {
  return (
    <div className="markdown-table-scroll" tabIndex={0}>
      <table>{children}</table>
    </div>
  );
}
