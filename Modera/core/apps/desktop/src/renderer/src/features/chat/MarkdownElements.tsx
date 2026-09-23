import { Children, isValidElement, useState } from "react";
import { Check, Copy, Code2 } from "lucide-react";
import { useTranslation } from "react-i18next";
export function MarkdownCode({ children }: { children?: React.ReactNode }) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const child = Children.toArray(children)[0];
  const props = isValidElement<{ className?: string; children?: unknown }>(
    child,
  )
    ? child.props
    : {};
  const language = props.className?.replace("language-", "") || "text";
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
              await navigator.clipboard.writeText(String(props.children ?? ""));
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
      <pre>{children}</pre>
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
