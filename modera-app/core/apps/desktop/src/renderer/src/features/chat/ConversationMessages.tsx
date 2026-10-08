import { AgentActivity } from "@modera/ui";
import { memo, useMemo, useState } from "react";
import { LoaderCircle, CheckCheck, Lightbulb } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ChatMessage, ToolDefinition } from "@modera/contracts";
import { MessageView, type MessageBookmarks } from "./MessageView";
import type { MessageDeletionContext } from "./DeleteMessageTurn";
import { ProcessToolGroup } from "./ProcessToolGroup";
import { groupTurns, isLiveFinalAnswer, projectProcess } from "./processProjection";
export { groupTurns } from "./processProjection";
import { indexToolResults } from "./toolPresentation";
import "./process-timeline.css";
import { TurnChanges } from "./TurnChanges";
import { extractProposedPlan } from "./plan-document";
import { planDocumentTitle } from "./plan-document";
import { PlanActions } from "./PlanDocument";
import { usePanels } from "../panels/PanelProvider";

function PlanConfirmation({ plan, onImplement, onRevise, busy, zh }: {
  plan: string;
  onImplement: (plan: string) => void;
  onRevise?: ((feedback: string) => void) | undefined;
  busy: boolean;
  zh: boolean;
}) {
  const [feedback, setFeedback] = useState("");
  const submitFeedback = () => {
    const value = feedback.trim();
    if (value && !busy) onRevise?.(value);
  };
  return <div className="plan-confirmation">
    <strong>{zh ? "实施此计划？" : "Implement this plan?"}</strong>
    <button type="button" className="plan-implement" disabled={busy} onClick={() => onImplement(plan)}>{zh ? "是，实施此计划" : "Yes, implement this plan"}</button>
    {onRevise && <form className="plan-revision" onSubmit={event => { event.preventDefault(); submitFeedback(); }}>
      <textarea aria-label={zh ? "告诉 Modera 如何修改计划" : "Tell Modera how to revise the plan"} placeholder={zh ? "否，请说明希望如何修改计划…" : "No, tell Modera how to revise the plan…"} value={feedback} maxLength={4000} rows={2} onChange={event => setFeedback(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); submitFeedback(); } }} />
      <button type="submit" disabled={busy || !feedback.trim()}>{zh ? "提交修改" : "Submit revision"}</button>
    </form>}
  </div>;
}

export const ConversationMessages = memo(function ConversationMessages({
  deletion,
  bookmarks,
  onQuote,
  onImplementPlan,
  onRevisePlan,
  planActionBusy = false,
  sourceMessageId,
  messages,
  live,
  running = false,
  liveResults,
  compaction,
  definitions,
  stopped: stoppedByHost = false,
  runMetrics,
}: {
  bookmarks?: MessageBookmarks | undefined;
  deletion?: MessageDeletionContext | undefined;
  onQuote?: ((message: ChatMessage, mode?: "quote" | "restore" | "branch" | "edit" | "regenerate" | "ask" | "explain" | "explore", passage?: string) => unknown | Promise<unknown>) | undefined;
  onImplementPlan?: ((plan: string) => void) | undefined;
  onRevisePlan?: ((feedback: string) => void) | undefined;
  planActionBusy?: boolean;
  sourceMessageId?: string | undefined;
  stopped?: boolean;
  runMetrics?: import("@modera/contracts").RunMetrics | undefined;
  messages: readonly ChatMessage[];
  live?: ChatMessage | undefined;
  running?: boolean;
  liveResults?: ReadonlyMap<string, ChatMessage> | undefined;
  compaction?: "running" | "completed" | undefined;
  definitions?: readonly ToolDefinition[] | undefined;
}) {
  const turns = useMemo(() => groupTurns(messages), [messages]);
  if (!turns.length && live)
    return (
      <ProcessTurn
        deletion={deletion}
        bookmarks={bookmarks}
        onQuote={onQuote}
        onImplementPlan={onImplementPlan}
        onRevisePlan={onRevisePlan}
        planActionBusy={planActionBusy}
        definitions={definitions}
        steps={[]}
        live={live}
        running={running}
        compaction={compaction}
        liveResults={liveResults}
      />
    );
  return (
    <>
      {turns.map((turn, index) => (
        <section className="conversation-turn" key={turn.id}>
          {turn.user && <div {...(turn.user.id === sourceMessageId ? { "data-source-target": true, tabIndex: -1 } : {})}><MessageView message={turn.user} onQuote={onQuote} bookmarks={bookmarks} deletion={deletion} /></div>}
          {turn.steps.filter(message => message.id === sourceMessageId).map(message => (
            <aside key={message.id} data-source-target tabIndex={-1} aria-label="Source message">
              <strong>Source · {message.role}</strong>
              <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{message.content}</pre>
            </aside>
          ))}
          <ProcessTurn
            deletion={deletion}
            bookmarks={bookmarks}
            onQuote={onQuote}
            onImplementPlan={index === turns.length - 1 ? onImplementPlan : undefined}
            onRevisePlan={index === turns.length - 1 ? onRevisePlan : undefined}
            planActionBusy={planActionBusy}
            planTurn={turn.user?.executionMode === "plan"}
            definitions={definitions}
            runMetrics={index === turns.length - 1 ? runMetrics : undefined}
            stopped={index === turns.length - 1 && stoppedByHost}
            steps={turn.steps}
            live={index === turns.length - 1 ? live : undefined}
            running={index === turns.length - 1 && running}
            compaction={index === turns.length - 1 ? compaction : undefined}
            liveResults={index === turns.length - 1 ? liveResults : undefined}
          />
        </section>
      ))}
    </>
  );
});
const ProcessTurn = memo(function ProcessTurn({
  deletion,
  bookmarks,
  onQuote,
  onImplementPlan,
  onRevisePlan,
  planActionBusy = false,
  planTurn = false,
  steps,
  live,
  running,
  liveResults,
  compaction,
  definitions,
  stopped: stoppedByHost = false,
  runMetrics,
}: {
  bookmarks?: MessageBookmarks | undefined;
  deletion?: MessageDeletionContext | undefined;
  onQuote?: ((message: ChatMessage, mode?: "quote" | "restore" | "branch" | "edit" | "regenerate" | "ask" | "explain" | "explore", passage?: string) => unknown | Promise<unknown>) | undefined;
  onImplementPlan?: ((plan: string) => void) | undefined;
  onRevisePlan?: ((feedback: string) => void) | undefined;
  planActionBusy?: boolean;
  planTurn?: boolean;
  stopped?: boolean;
  runMetrics?: import("@modera/contracts").RunMetrics | undefined;
  steps: readonly ChatMessage[];
  live?: ChatMessage | undefined;
  running: boolean;
  liveResults?: ReadonlyMap<string, ChatMessage> | undefined;
  compaction?: "running" | "completed" | undefined;
  definitions?: readonly ToolDefinition[] | undefined;
}) {
  const { i18n } = useTranslation();
  const panels = usePanels();
  const zh = i18n.language.startsWith("zh");
  const liveFinalAnswer = isLiveFinalAnswer(live);
  const savedCallIds = new Set(steps.flatMap(message => message.toolCalls?.map(call => call.id) ?? []));
  const liveProcess = live && !liveFinalAnswer ? { ...live, toolCalls: live.toolCalls?.filter(call => !savedCallIds.has(call.id)) ?? [] }
    : live?.thinking ? { ...live, content: "", toolCalls: [] } : undefined;
  const { items, final, last } = useMemo(
    () =>
      projectProcess(liveProcess ? [...steps, liveProcess] : steps, running),
    [steps, live, running],
  );
  const proposedPlan = planTurn && final?.content ? extractProposedPlan(final.content) : undefined;
  const results = useMemo(
    () => new Map([...indexToolResults(steps), ...(liveResults ?? [])]),
    [steps, liveResults],
  );
  const metrics = live?.metrics ?? runMetrics ?? last?.metrics;
  const stopped = !running && (stoppedByHost || last?.outcome === "cancelled");
  const seconds = Math.max(0, Math.floor((metrics?.durationMs ?? 0) / 1000));
  const elapsed = zh
    ? (seconds < 60 ? `用时 ${seconds}秒` : `用时 ${Math.floor(seconds / 60)}分钟${seconds % 60}秒`)
    : (seconds < 60 ? `Worked for ${seconds}s` : `Worked for ${Math.floor(seconds / 60)}m ${seconds % 60}s`);
  return (
    <div className="process-turn">
      {(items.length > 0 || running || stopped || steps.some(message => message.delegationReport)) && (
        <AgentActivity label={elapsed} status={running ? "running" : stopped ? "denied" : "complete"} collapseOnComplete defaultOpen={running || (stopped && !final?.content)}
          items={items.map(item => ({ id: item.id, kind: item.kind === "message" ? "message" : "tool", title: item.kind === "message" ? (zh ? "思考与消息" : "Reasoning and message") : (zh ? "工具执行" : "Tool execution"), embedded: true,
            content: item.kind === "message" ? <MessageView message={item.message} reasoningOpen={false} live={item.message.id === live?.id && running && !live?.toolCalls?.length && (!item.message.thinking || !live?.content)} intermediate /> : <ProcessToolGroup item={item} results={results} running={running} zh={zh} definitions={definitions} />,
          }))}>
              {compaction && (
                <div
                  className={`process-compaction ${compaction}`}
                  role="status"
                >
                  {compaction === "running" ? (
                    <LoaderCircle size={14} className="tool-spinner" />
                  ) : (
                    <CheckCheck size={14} />
                  )}
                  <span>
                    {compaction === "running"
                      ? zh
                        ? "正在压缩上下文"
                        : "Compacting context"
                      : zh
                        ? "上下文已压缩"
                        : "Context compacted"}
                  </span>
                  <small>
                    {compaction === "running"
                      ? zh
                        ? "整理任务进展，保留关键要求"
                        : "Preserving requirements and progress"
                      : zh
                        ? "继续执行任务"
                        : "Continuing task"}
                  </small>
                </div>
              )}
          {stopped && !final?.content && (
            <p className="process-stopped" role="status">
              {zh
                ? "已停止，尚未生成最终回复。执行记录保留在上方。"
                : "Stopped before a final response. Execution details are preserved above."}
            </p>
          )}
        </AgentActivity>
      )}
      {final?.content && (proposedPlan ? <section className="plan-document" aria-label={zh ? "计划文档" : "Plan document"}>
        <header><Lightbulb size={16} aria-hidden="true" /><span>{zh ? "计划" : "Plan"}</span><PlanActions messageId={final.id} content={proposedPlan} onOpen={() => panels.openPlan(final.id, planDocumentTitle(proposedPlan, zh ? "计划" : "Plan"), proposedPlan)} /></header>
        <div className="plan-document-preview"><MessageView message={{ ...final, content: proposedPlan, thinking: "" }} onQuote={onQuote} bookmarks={bookmarks} deletion={deletion} /></div>
        {onImplementPlan && <PlanConfirmation key={final.id} plan={proposedPlan} onImplement={onImplementPlan} onRevise={onRevisePlan} busy={planActionBusy} zh={zh} />}
      </section> : <MessageView message={{ ...final, thinking: "" }} onQuote={onQuote} bookmarks={bookmarks} deletion={deletion} />)}
      {live?.content && liveFinalAnswer && (
          <MessageView message={{ ...live, thinking: "" }} live={running} />
        )}
      {steps.flatMap(message => message.changes ?? []).map(summary => <TurnChanges key={`${summary.owner}:${summary.runId}`} summary={summary} />)}
    </div>
  );
});
