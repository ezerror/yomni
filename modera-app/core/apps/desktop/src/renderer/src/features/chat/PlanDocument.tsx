import { useState } from "react";
import { Check, Copy, Download, Lightbulb, PanelRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { MarkdownCode, MarkdownTable } from "./MarkdownElements";
import { downloadMessage } from "./message-export";
import { PreviewLink } from "../panels/PreviewLink";

export function PlanActions({
  messageId,
  content,
  onOpen,
}: {
  messageId: string;
  content: string;
  onOpen?: () => void;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  return (
    <div className="plan-document-actions">
      <button
        type="button"
        title={zh ? "下载计划" : "Download plan"}
        aria-label={zh ? "下载计划" : "Download plan"}
        onClick={() =>
          downloadMessage({
            id: `plan-${messageId}`,
            role: "assistant",
            content,
            createdAt: "",
          })
        }
      >
        <Download size={16} />
      </button>
      <button
        type="button"
        title={
          copyError
            ? zh
              ? "复制失败"
              : "Copy failed"
            : copied
              ? zh
                ? "已复制"
                : "Copied"
              : zh
                ? "复制计划"
                : "Copy plan"
        }
        aria-label={zh ? "复制计划" : "Copy plan"}
        onClick={() =>
          void navigator.clipboard
            .writeText(content)
            .then(() => {
              setCopied(true);
              setCopyError(false);
            })
            .catch(() => setCopyError(true))
        }
      >
        {copied ? <Check size={16} /> : <Copy size={16} />}
      </button>
      {onOpen && (
        <button
          type="button"
          title={zh ? "在侧边栏打开计划" : "Open plan in side panel"}
          aria-label={zh ? "在侧边栏打开计划" : "Open plan in side panel"}
          onClick={onOpen}
        >
          <PanelRight size={16} />
        </button>
      )}
    </div>
  );
}

export function PlanSidePanel({
  messageId,
  content,
}: {
  messageId: string;
  content: string;
}) {
  const { i18n } = useTranslation();
  return (
    <section
      className="plan-side-panel"
      aria-label={i18n.language.startsWith("zh") ? "完整计划" : "Full plan"}
    >
      <header>
        <Lightbulb size={16} aria-hidden="true" />
        <span>{i18n.language.startsWith("zh") ? "计划" : "Plan"}</span>
        <PlanActions messageId={messageId} content={content} />
      </header>
      <div className="markdown" dir="auto">
        <Markdown
          remarkPlugins={[remarkGfm]}
          components={{
            a: PreviewLink,
            pre: MarkdownCode,
            table: MarkdownTable,
          }}
        >
          {content}
        </Markdown>
      </div>
    </section>
  );
}
