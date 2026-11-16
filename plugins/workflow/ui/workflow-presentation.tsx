import React, { useEffect, useState } from "react";
import {
  localizeMetadata,
  type ToolDefinition,
  type ToolInputPreview,
} from "@yomni/contracts";
import type { WorkflowGraph } from "../src/graph";
import manifest from "../yomni-manifest.json";
import WorkflowTool from "./workflow-tool";
import { workflowText } from "./i18n";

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
    preview?: ToolInputPreview;
  };
  api: {
    signal: AbortSignal;
    openConversation(sessionId: string): Promise<boolean>;
    command: { execute<T>(id: string, input: unknown): Promise<T> };
    onInvalidate(listener: () => void): () => void;
  };
}
export default function WorkflowPresentation({
  context,
  presentation,
  api,
}: Props) {
  const t = workflowText(context.locale);
  const [data, setData] = useState<unknown>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const previewGraph = presentation.preview?.data?.workflowGraph as
    | WorkflowGraph
    | undefined;
  useEffect(() => {
    if (previewGraph) return;
    let alive = true;
    let revision = 0;
    const refresh = async () => {
      const current = ++revision;
      try {
        const value = await api.command.execute(
          "yomni.workflow.presentation.read",
          {},
        );
        if (alive && current === revision && !api.signal.aborted) {
          setData(value);
          setError("");
        }
      } catch {
        if (alive && current === revision && !api.signal.aborted)
          setError(
            t(
              "The workflow could not be loaded. Reopen the conversation.",
              "无法读取工作流，请重新打开会话。",
            ),
          );
      }
    };
    void refresh();
    const stop = api.onInvalidate(() => void refresh());
    return () => {
      alive = false;
      stop();
    };
  }, [api, context.tool.name, context.tool.result, Boolean(previewGraph)]);
  if (error && !data) throw new Error(error);
  if (!data && !previewGraph) return <>{presentation.fallback}</>;
  const act = async (action: string, value?: string) => {
    setBusy(true);
    setError("");
    try {
      await api.command.execute("yomni.workflow.presentation.act", {
        action,
        value,
      });
      return true;
    } catch {
      if (!api.signal.aborted)
        setError(
          t(
            "The action failed. Check the workflow and try again.",
            "操作失败，请检查工作流内容后重试。",
          ),
        );
      return false;
    } finally {
      if (!api.signal.aborted) setBusy(false);
    }
  };
  const definition = manifest.tools.find(
    (tool) => tool.id === context.tool.name,
  )!;
  return (
    <WorkflowTool
      call={{ id: "", name: context.tool.name, input: context.tool.input }}
      result={context.tool.result}
      title={
        localizeMetadata(definition as ToolDefinition, context.locale).title
      }
      locale={context.locale.startsWith("zh") ? "zh" : "en"}
      data={data}
      previewGraph={previewGraph}
      busy={busy}
      error={error}
      act={act}
      openConversation={api.openConversation}
      {...presentation}
    />
  );
}
