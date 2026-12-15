import React, { useEffect, useState } from "react";
import { AgentStepPreview, Button, Textarea, ToolExecution } from "@yomni/ui";
import { MessageSquarePlus, X } from "@yomni/ui/icons";
import type { PluginToolRendererProps } from "@yomni/plugin-sdk/agent";
import type { ConversationExecutorCatalog } from "@yomni/contracts";
import type { FlowRecord } from "../src/store";
import { normalizeGraph } from "../src/graph";
import type { WorkflowGraph } from "../src/graph";
import { WorkflowCanvas, type WorkflowModelOption } from "./canvas";
import { workflowError, workflowText } from "./i18n";

function StepPreview({
  graph,
  states,
}: {
  graph: WorkflowGraph;
  states?: FlowRecord["nodes"];
}) {
  const next = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (!next.has(edge.source)) next.set(edge.source, []);
    next.get(edge.source)!.push(edge.target);
  }
  return (
    <AgentStepPreview
      steps={graph.nodes.map((node) => ({
        id: node.id,
        label: node.label,
        detail: states?.[node.id]?.output || node.description || node.prompt,
        completed: states?.[node.id]?.status === "completed",
        next: next.get(node.id) ?? [],
      }))}
    />
  );
}

export default function WorkflowTool({
  call,
  result,
  state,
  title,
  locale,
  open,
  onOpenChange,
  data,
  previewGraph,
  busy,
  error,
  act,
  openConversation,
}: PluginToolRendererProps & {
  previewGraph?: WorkflowGraph;
  openConversation?(sessionId: string): Promise<boolean>;
}) {
  const snapshot = data as
    | {
        flow?: FlowRecord;
        pending?: boolean;
        active?: boolean;
        models?: WorkflowModelOption[];
        executors?: ConversationExecutorCatalog;
      }
    | undefined;
  const flow = snapshot?.flow;
  const t = workflowText(locale);
  const [graph, setGraph] = useState(flow?.graph);
  const [feedback, setFeedback] = useState("");
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [validationError, setValidationError] = useState("");
  useEffect(() => {
    setGraph(flow?.graph);
  }, [flow?.updatedAt]);
  const action = (id: string, value: Record<string, unknown>) =>
    act?.(id, JSON.stringify(value));
  const save = async () => {
    if (!flow || !graph) return false;
    try {
      normalizeGraph(graph);
      setValidationError("");
    } catch (cause) {
      setValidationError(workflowError(cause, locale));
      return false;
    }
    return await action("updateGraph", { flowId: flow.id, graph });
  };
  const openSidebar = async () => {
    if (!flow || busy) return;
    if (flow.status === "draft" && !(await save())) return;
    await action("openCanvas", { flowId: flow.id });
  };
  const zh = locale === "zh";
  return (
    <ToolExecution
      kind="tasks"
      name={call.name}
      title={title}
      state={state}
      input={call.input}
      output={result}
      error={
        error
          ? zh
            ? "操作失败，请检查工作流内容后重试。"
            : "The action failed. Check the workflow and try again."
          : undefined
      }
      tone="violet"
      locale={locale}
      open={open}
      onOpenChange={onOpenChange}
      awaitingInput={Boolean(snapshot?.pending && !snapshot.active)}
    >
      {flow && graph ? (
        <div className="yomni-wf-result">
          <StepPreview graph={graph} states={flow.nodes} />
          <WorkflowCanvas
            graph={graph}
            models={snapshot?.models}
            executors={snapshot?.executors}
            locale={locale}
            selection={flow.selection}
            states={flow.nodes}
            editable={flow.status === "draft"}
            onChange={(next) => {
              setGraph(next);
              setValidationError("");
            }}
            onOpenConversation={(id) => void openConversation?.(id)}
            onOpenSidebar={() => void openSidebar()}
          />
          {error && (
            <p role="alert">
              {zh
                ? "请检查工作流内容后重试。"
                : "Check the workflow and try again."}
            </p>
          )}
          {validationError && (
            <p className="yomni-wf-validation-error" role="alert">
              {validationError}
            </p>
          )}
          {flow.status === "draft" && (
            <div className="yomni-wf-actions">
              <Button
                size="small"
                variant="quiet"
                disabled={busy}
                onClick={() => void save()}
              >
                {zh ? "保存画布" : "Save graph"}
              </Button>
              <Button
                size="small"
                variant="primary"
                disabled={busy}
                onClick={() =>
                  void (async () => {
                    if (!flow || !graph) return;
                    const saved = await save();
                    if (saved) await action("execute", { flowId: flow.id });
                  })()
                }
              >
                {zh ? "执行工作流" : "Execute workflow"}
              </Button>
            </div>
          )}
          {flow.status === "draft" &&
            snapshot?.pending &&
            (feedbackOpen ? (
              <div className="yomni-wf-feedback yomni-wf-review">
                <div className="yomni-wf-review-heading">
                  <span>
                    <MessageSquarePlus size={15} />
                    {zh ? "让 Agent 修改" : "Request a revision"}
                  </span>
                  <Button
                    size="icon"
                    variant="quiet"
                    aria-label={zh ? "关闭修改意见" : "Close revision"}
                    onClick={() => setFeedbackOpen(false)}
                  >
                    <X size={15} />
                  </Button>
                </div>
                <Textarea
                  label={zh ? "希望调整什么？" : "What should change?"}
                  value={feedback}
                  onChange={(event) => setFeedback(event.target.value)}
                  rows={3}
                />
                <Button
                  className="yomni-wf-review-submit"
                  size="small"
                  variant="primary"
                  disabled={busy || !feedback.trim()}
                  onClick={() =>
                    void action("feedback", { flowId: flow.id, text: feedback })
                  }
                >
                  {zh ? "交给 Agent 修改" : "Request revision"}
                </Button>
              </div>
            ) : (
              <div className="yomni-wf-feedback-trigger">
                <Button
                  size="small"
                  variant="quiet"
                  onClick={() => setFeedbackOpen(true)}
                >
                  <MessageSquarePlus size={14} />
                  {zh ? "提出修改意见" : "Request changes"}
                </Button>
              </div>
            ))}
          {flow.status === "running" && (
            <Button
              size="small"
              variant="quiet"
              disabled={busy}
              onClick={() => void action("stop", { flowId: flow.id })}
            >
              {zh ? "停止" : "Stop"}
            </Button>
          )}
          {flow.status === "failed" && (
            <div className="yomni-wf-feedback">
              <Textarea
                label={zh ? "续跑说明" : "Continue instructions"}
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                rows={2}
              />
              <Button
                size="small"
                disabled={busy}
                onClick={() =>
                  void action("resume", {
                    flowId: flow.id,
                    continuePrompt: prompt,
                  })
                }
              >
                {zh ? "续跑失败节点" : "Resume failed node"}
              </Button>
            </div>
          )}
        </div>
      ) : previewGraph ? (
        <div className="yomni-wf-result yomni-wf-generating">
          <div className="yomni-wf-generating-status" role="status">
            {t("Generating workflow", "正在生成工作流")} (
            {previewGraph.nodes.length} {t("nodes", "节点")},{" "}
            {previewGraph.edges.length} {t("connections", "连线")})
          </div>
          <StepPreview graph={previewGraph} />
          <WorkflowCanvas
            graph={previewGraph}
            locale={locale}
            editable={false}
            generating
          />
        </div>
      ) : (
        <p>
          {state === "running"
            ? zh
              ? "正在准备工作流…"
              : "Preparing workflow…"
            : zh
              ? "工作流记录不可用。"
              : "Workflow record unavailable."}
        </p>
      )}
    </ToolExecution>
  );
}
