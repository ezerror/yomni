import React, { useEffect, useState } from "react";
import { localizeMetadata, type ToolDefinition } from "@yomni/contracts";
import QuestionResult from "./question-result";
import manifest from "../yomni-manifest.json";
interface Props {
  context: {
    locale: string;
    tool: { name: string; input: unknown; result?: string };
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
export default function InteractionPresentation({
  context,
  presentation,
  api,
}: Props) {
  const [data, setData] = useState<unknown>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true,
      sequence = 0;
    const refresh = async () => {
      const selected = ++sequence;
      try {
        const value = await api.command.execute(
          "yomni.interaction.presentation.read",
          {},
        );
        if (alive && selected === sequence && !api.signal.aborted) {
          setData(value);
          setError("");
        }
      } catch (error) {
        if (alive && selected === sequence && !api.signal.aborted)
          setError(String(error));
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
  }, [api, context.tool.name, context.tool.result]);
  if (error && !data) throw new Error(error);
  if (!data) return <>{presentation.fallback}</>;
  const act = async (action: string, value?: string) => {
    setBusy(true);
    setError("");
    try {
      await api.command.execute("yomni.interaction.presentation.respond", {
        action,
        ...(value === undefined ? {} : { value }),
      });
      return true;
    } catch (error) {
      if (!api.signal.aborted) setError(String(error));
      return false;
    } finally {
      if (!api.signal.aborted) setBusy(false);
    }
  };
  const definition = manifest.tools.find(
    (tool) => tool.id === context.tool.name,
  )!;
  return (
    <QuestionResult
      call={{ id: "", name: context.tool.name, input: context.tool.input }}
      result={context.tool.result}
      title={
        localizeMetadata(definition as ToolDefinition, context.locale).title
      }
      data={data}
      busy={busy}
      error={error}
      act={act}
      draftAnswer={(draftId, answer) => api.command.execute("yomni.interaction.presentation.draft", {draftId, ...(answer ? {answer} : {})})}
      pickAttachments={(draftId) => api.command.execute("yomni.interaction.presentation.pick-files", {draftId})}
      locale={context.locale.startsWith("zh") ? "zh" : "en"}
      {...presentation}
    />
  );
}
