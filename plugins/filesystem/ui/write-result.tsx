import React, { useEffect, useState } from "react";
import {
  AgentFileChange,
  ToolExecution,
  parseToolOutput,
  type AgentFileChangeData,
} from "@yomni/ui";
interface Props {
  context: {
    locale: string;
    tool: {
      name: string;
      input: unknown;
      result?: string;
      phase: "approval" | "result";
    };
  };
  presentation: {
    state: "running" | "done" | "failed" | "interrupted";
    open: boolean;
    onOpenChange(open: boolean): void;
    fallback: React.ReactNode;
  };
  api: {
    signal: AbortSignal;
    command: { execute<T>(id: string, input: unknown): Promise<T> };
    onInvalidate(listener: () => void): () => void;
  };
}
export default function WriteResult({ context, presentation, api }: Props) {
  const [view, setView] = useState<{
    binding: Props["api"];
    title: string;
    data: AgentFileChangeData;
  }>();
  const [error, setError] = useState<{ binding: Props["api"]; cause: Error }>();
  const resultReady =
    context.tool.phase === "approval" || !!context.tool.result;
  useEffect(() => {
    if (!resultReady) return;
    let alive = true,
      revision = 0;
    const refresh = async () => {
      const selected = ++revision;
      try {
        const value = await api.command.execute<{
          title: string;
          data: AgentFileChangeData;
        }>("yomni.filesystem.presentation.read", {});
        if (alive && selected === revision && !api.signal.aborted) {
          setView({ ...value, binding: api });
          setError(undefined);
        }
      } catch (cause) {
        if (alive && selected === revision && !api.signal.aborted)
          setError({
            binding: api,
            cause: cause instanceof Error ? cause : new Error(String(cause)),
          });
      }
    };
    void refresh();
    const stop = api.onInvalidate(() => {
      void refresh();
    });
    return () => {
      alive = false;
      stop();
    };
  }, [api, resultReady]);
  if (!resultReady) return <>{presentation.fallback}</>;
  if (error?.binding === api) throw error.cause;
  if (!view || view.binding !== api) return <>{presentation.fallback}</>;
  const call = context.tool;
  const result = call.result;
  const { state, open, onOpenChange } = presentation;
  const title = view.title;
  const data = view.data;
  const locale = context.locale.startsWith("zh") ? "zh" : "en";
  const payload = data ?? (result ? parseToolOutput(result) : undefined);
  const value = (
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? payload
      : {}
  ) as AgentFileChangeData;
  const changes = (
    value as AgentFileChangeData & { changes?: AgentFileChangeData[] }
  ).changes;
  const review = (
    <AgentFileChange
      value={changes?.length ? { ...value, files: changes } : value}
      locale={locale}
    />
  );
  if (value.approval) return review;
  return (
    <ToolExecution
      kind="edit"
      name={call.name}
      title={title}
      target={value.path}
      state={state}
      input={call.input}
      output={result ? parseToolOutput(result) : undefined}
      tone="amber"
      locale={locale}
      open={open}
      onOpenChange={onOpenChange}
    >
      {review}
    </ToolExecution>
  );
}
