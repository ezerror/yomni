import React from "react";
import {
  AgentDocumentResult,
  AgentWebPage,
  webPageHost,
  AgentWebResults,
  ToolExecution,
  parseToolOutput,
} from "@yomni/ui";
import type { PluginToolRendererProps } from "@yomni/plugin-sdk/agent";
type WebData = {
  kind?: string;
  pending?: boolean;
  message?: string;
  description?: string;
  preview?: string;
  query?: string;
  results?: Record<string, unknown>[];
  engine?: string;
  partial?: boolean;
  limit?: number;
  url?: string;
  title?: string;
  text?: string;
  truncated?: boolean;
  characterLabel?: string;
};
export default function WebResult({
  call,
  result,
  state,
  title,
  locale,
  open,
  onOpenChange,
  data,
  error,
}: PluginToolRendererProps) {
  const value = data as WebData | undefined;
  const t = (zh: string, en: string) => (locale === "zh" ? zh : en);
  return (
    <ToolExecution
      kind={call.name === "web_search" ? "search" : "web"}
      name={call.name}
      title={title}
      target={value?.query ?? (webPageHost(value?.url) || value?.title)}
      metric={
        value?.kind === "search"
          ? `${value.results?.length ?? 0} ${t("条结果", "results")}${value.engine ? " · " + value.engine : ""}`
          : undefined
      }
      state={state}
      error={error}
      input={call.input}
      output={result ? parseToolOutput(result) : undefined}
      tone={call.name === "web_search" ? "blue" : "teal"}
      locale={locale}
      open={open}
      onOpenChange={onOpenChange}
    >
      {value ? (
        <div className="yomni-agent-tool-view">
          {value.message && <p role="status">{value.message}</p>}
          {value.description && <small>{value.description}</small>}
          {value.partial && (
            <small>
              {t(
                "当前展示部分结果，完整内容可通过结果引用继续读取。",
                "Partial preview; use the result reference to read more.",
              )}
            </small>
          )}
          {value.kind === "search" && (
            <AgentWebResults items={value.results ?? []} />
          )}
          {value.kind === "document" && (
            <AgentWebPage
              url={value.url}
              title={value.title}
              text={value.text}
              truncated={value.truncated || value.partial}
            />
          )}
          {value.preview && (
            <AgentDocumentResult
              label={t("部分结果", "Partial result")}
              value={value.preview}
            />
          )}
        </div>
      ) : null}
    </ToolExecution>
  );
}
