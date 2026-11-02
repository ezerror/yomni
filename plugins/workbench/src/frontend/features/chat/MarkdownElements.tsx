import type { ReactNode } from "react";
import {
  MarkdownCode as SharedMarkdownCode,
  MarkdownTable,
  codeText,
} from "@anypal/ui/markdown";
import { useTranslation } from "react-i18next";
import { MermaidDiagram } from "./MermaidDiagram";

export { MarkdownTable, codeText };

export function MarkdownCode({ children }: { children?: ReactNode }) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  return (
    <SharedMarkdownCode
      copyCode={(source) => navigator.clipboard.writeText(source)}
      renderDiagram={(source, sourceLabel, fallback) => (
        <MermaidDiagram source={source} sourceLabel={sourceLabel}>
          {fallback}
        </MermaidDiagram>
      )}
      labels={
        zh
          ? {
              copy: "复制",
              copied: "已复制",
              copyFailed: "复制失败",
              diagramSource: "图表源码",
            }
          : {
              copy: "Copy",
              copied: "Copied",
              copyFailed: "Copy failed",
              diagramSource: "Diagram source",
            }
      }
    >
      {children}
    </SharedMarkdownCode>
  );
}
