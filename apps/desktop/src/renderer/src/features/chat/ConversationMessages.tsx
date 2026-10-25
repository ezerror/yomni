import { committedDraft } from "./process-render-identity";
import { VirtualTurn } from "./VirtualTurn";
import { ProcessActivity } from "./ProcessActivity";
import { useProcessElapsed } from "./use-process-elapsed";
import { memo, useMemo, useRef, useState } from "react";
import { LoaderCircle, CheckCheck, Lightbulb, GitBranch } from "@anypal/ui/icons";
import { Button, AgentIdentity, type AgentIdentityProps } from "@anypal/ui";
import { useTranslation } from "react-i18next";
import type { ChatMessage, Conversation, ToolDefinition } from "@anypal/contracts";
import { MessageView, type MessageBookmarks } from "./MessageView";
import type { MessageDeletionContext } from "./DeleteMessageTurn";
import { ProcessToolGroup } from "./ProcessToolGroup";
import {
  groupTurns,
  isLiveFinalAnswer,
  projectProcess,
  splitProcessAtTool,
  type ProcessItem,
} from "./processProjection";
export { groupTurns } from "./processProjection";
import { indexToolResults } from "./toolPresentation";
import "./process-timeline.css";
import "./setup-activity.css";
import { PluginMessageAttachments } from "../plugin-ui/PluginMessageAttachments";
import { messagePluginAttachments } from "../../../../shared/plugin-message-attachments";
import { extractProposedPlan } from "./plan-document";
import { planDocumentTitle } from "./plan-document";
import { PlanActions } from "./PlanDocument";
import { usePanels } from "../panels/PanelProvider";
import { ToolTimeline } from "./ToolTimeline";
import { ConversationImages } from "./ConversationImages";

export const ConversationMessages = memo(function ConversationMessages({
  identity,
  detail = false,
  deletion,
  bookmarks,
  onQuote,
  sourceMessageId,
  messages,
  live,
  running = false,
  liveResults,
  compaction,
  definitions,
  stopped: stoppedByHost = false,
  runMetrics,
  goal,
}: {
  goal?: Conversation["goal"];
  identity?: AgentIdentityProps | undefined;
  detail?: boolean;
  bookmarks?: MessageBookmarks | undefined;
  deletion?: MessageDeletionContext | undefined;
  onQuote?:
    | ((
        message: ChatMessage,
        mode?:
          | "quote"
          | "restore"
          | "branch"
          | "edit"
          | "regenerate"
          | "ask"
          | "explain"
          | "explore",
        passage?: string,
      ) => unknown | Promise<unknown>)
    | undefined;
  sourceMessageId?: string | undefined;
  stopped?: boolean;
  runMetrics?: import("@anypal/contracts").RunMetrics | undefined;
  messages: readonly ChatMessage[];
  live?: ChatMessage | undefined;
  running?: boolean;
  liveResults?: ReadonlyMap<string, ChatMessage> | undefined;
  compaction?: "running" | "completed" | undefined;
  definitions?: readonly ToolDefinition[] | undefined;
}) {
  const { i18n } = useTranslation();
  const previousTurns = useRef<ReturnType<typeof groupTurns>>([]);
  const turns = useMemo(() => {
    const old = new Map(previousTurns.current.map((turn) => [turn.id, turn]));
    const next = groupTurns(messages).map((turn) => {
      const previous = old.get(turn.id);
      return previous &&
        previous.user === turn.user &&
        previous.steps.length === turn.steps.length &&
        previous.steps.every((message, index) => message === turn.steps[index])
        ? previous
        : turn;
    });
    previousTurns.current = next;
    return next;
  }, [messages]);
  if (!turns.length && live)
    return (
      <ProcessTurn
        identity={identity}
        detail={detail}
        deletion={deletion}
        bookmarks={bookmarks}
        onQuote={onQuote}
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
          {turn.user && (
            <div
              {...(turn.user.id === sourceMessageId
                ? { "data-source-target": true, tabIndex: -1 }
                : {})}
            >
              <MessageView
                canEdit={index === turns.length - 1 && !running}
                message={turn.user}
                onQuote={onQuote}
                bookmarks={bookmarks}
                deletion={deletion}
              />
            </div>
          )}
          {turn.user && turn.user.setupActivity && (
            <SetupActivityCard activity={turn.user.setupActivity} />
          )}
          {turn.user &&
            (turn.user.id === goal?.startMessageId ||
              (!goal?.startMessageId &&
                turn.user.executionMode === "goal" &&
                turn.user.content === goal?.objective)) && (
              <div className="goal-message-marker">
                ◎ {isChinese(i18n.language) ? "设为目标" : "Set as goal"}
              </div>
            )}
          {turn.steps
            .filter((message) => message.id === sourceMessageId)
            .map((message) => (
              <aside
                key={message.id}
                data-source-target
                tabIndex={-1}
                aria-label="Source message"
              >
                <strong>Source · {message.role}</strong>
                <pre
                  style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
                >
                  {message.content}
                </pre>
              </aside>
            ))}
          <VirtualTurn
            initialVisible={index >= turns.length - 4}
            pinned={
              index === turns.length - 1 ||
              turn.steps.some((message) => message.id === sourceMessageId)
            }
          >
            <ProcessTurn
              identity={identity}
              detail={detail}
              deletion={deletion}
              bookmarks={bookmarks}
              onQuote={onQuote}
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
          </VirtualTurn>
          {goal?.status === "complete" &&
            goal.endMessageId &&
            turn.steps.some((message) => message.id === goal.endMessageId) && (
              <div className="goal-completion-marker" role="status">
                ✓ {isChinese(i18n.language) ? "目标已完成" : "Goal completed"}
                {goal.startedAt && goal.completedAt
                  ? ` · ${formatGoalDuration(goal.startedAt, goal.completedAt, i18n.language)}`
                  : ""}
              </div>
            )}
        </section>
      ))}
    </>
  );
});

function SetupActivityCard({
  activity,
}: {
  activity: NonNullable<ChatMessage["setupActivity"]>;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const act = async (fallback: boolean) => {
    setBusy(true);
    try {
      if (fallback)
        await window.pal.runs.continueWithoutWorkspace(activity.runId);
      else await window.pal.runs.cancel(activity.runId);
      setError("");
    } catch {
      setError(
        zh
          ? "操作未完成，请刷新对话后重试"
          : "Action failed; refresh and retry",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className={`setup-activity ${activity.status}`} role="status">
      <div className="setup-activity-heading">
        <GitBranch size={15} />
        <span>
          {activity.status === "done"
            ? activity.completedTitle
            : activity.title}
        </span>
      </div>
      <div className="setup-activity-body">
        {activity.steps.map((step, index) => (
          <div className="setup-activity-step" key={index}>
            {activity.status === "running" &&
            index === activity.steps.length - 1 ? (
              <LoaderCircle size={14} className="tool-spinner" />
            ) : (
              <CheckCheck size={14} />
            )}
            <span>{step.label}</span>
          </div>
        ))}
        <div className="setup-activity-footer">
          <details>
            <summary>{zh ? "更多详情" : "Details"}</summary>
            <pre>
              {activity.steps
                .map((step) => step.detail ?? step.label)
                .join("\n")}
            </pre>
          </details>
          {activity.status === "running" && (
            <div className="setup-activity-actions">
              <Button
                size="small"
                variant="quiet"
                disabled={busy}
                onClick={() => void act(true)}
              >
                {zh ? "不使用工作树" : "Use project workspace"}
              </Button>
              <Button
                size="small"
                variant="quiet"
                disabled={busy}
                onClick={() => void act(false)}
              >
                {zh ? "取消" : "Cancel"}
              </Button>
            </div>
          )}
        </div>
        {error && <p role="alert">{error}</p>}
      </div>
    </section>
  );
}
const isChinese = (language: string): boolean => language.startsWith("zh");
function formatGoalDuration(
  start: string,
  end: string,
  language: string,
): string {
  const seconds = Math.max(
    0,
    Math.floor((Date.parse(end) - Date.parse(start)) / 1000),
  );
  if (!Number.isFinite(seconds)) return "";
  return language.startsWith("zh")
    ? seconds < 60
      ? `${seconds} 秒`
      : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`
    : seconds < 60
      ? `${seconds}s`
      : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
const ProcessTurn = memo(function ProcessTurn({
  identity,
  detail = false,
  deletion,
  bookmarks,
  onQuote,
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
  identity?: AgentIdentityProps | undefined;
  detail?: boolean;
  bookmarks?: MessageBookmarks | undefined;
  deletion?: MessageDeletionContext | undefined;
  onQuote?:
    | ((
        message: ChatMessage,
        mode?:
          | "quote"
          | "restore"
          | "branch"
          | "edit"
          | "regenerate"
          | "ask"
          | "explain"
          | "explore",
        passage?: string,
      ) => unknown | Promise<unknown>)
    | undefined;
  planTurn?: boolean;
  stopped?: boolean;
  runMetrics?: import("@anypal/contracts").RunMetrics | undefined;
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
  const identities = useRef(new Map<string, string>());
  const previousDraft = useRef<ChatMessage | undefined>(undefined);
  const previousIds = useRef<ReadonlySet<string>>(new Set());
  const committed = committedDraft(
    previousDraft.current,
    previousIds.current,
    steps,
  );
  if (committed && previousDraft.current)
    identities.current.set(committed.id, previousDraft.current.id);
  previousDraft.current = live;
  previousIds.current = new Set(steps.map((message) => message.id));
  const savedCallIds = new Set(
    steps.flatMap((message) => message.toolCalls?.map((call) => call.id) ?? []),
  );
  const liveProcess =
    live && !liveFinalAnswer
      ? {
          ...live,
          toolCalls:
            live.toolCalls?.filter((call) => !savedCallIds.has(call.id)) ?? [],
        }
      : live?.thinking
        ? { ...live, content: "", toolCalls: [] }
        : undefined;
  const { items, final, last } = useMemo(
    () =>
      projectProcess(liveProcess ? [...steps, liveProcess] : steps, running),
    [steps, live, running],
  );
  const proposedPlan =
    planTurn && final?.content ? extractProposedPlan(final.content) : undefined;
  const planCall = items
    .flatMap((item) => (item.kind === "tools" ? item.calls : []))
    .filter((call) => call.name === "approve_plan")
    .at(-1);
  const submittedPlan =
    typeof (planCall?.input as { plan?: unknown } | undefined)?.plan ===
    "string"
      ? (planCall!.input as { plan: string }).plan
      : undefined;
  const processSegments = planCall
    ? splitProcessAtTool(items, planCall.id)
    : { before: items, after: [] };
  const results = useMemo(
    () => new Map([...indexToolResults(steps), ...(liveResults ?? [])]),
    [steps, liveResults],
  );
  const attachments = steps.flatMap(messagePluginAttachments);
  const turnAttachments = attachments.length ? (
    <PluginMessageAttachments items={attachments} />
  ) : undefined;
  const metrics = live?.metrics ?? runMetrics ?? last?.metrics;
  const stopped = !running && (stoppedByHost || last?.outcome === "cancelled");
  const elapsed = useProcessElapsed({
    durationMs: metrics?.durationMs ?? 0,
    running,
    zh,
  });
  const activityItems = (segment: readonly ProcessItem[]) =>
    segment.map((item, index) => ({
      id:
        item.kind === "message"
          ? item.id.endsWith("-thinking")
            ? `${identities.current.get(item.message.id) ?? item.message.id}-thinking`
            : (identities.current.get(item.message.id) ?? item.id)
          : item.id,
      kind: item.kind === "message" ? ("message" as const) : ("tool" as const),
      title:
        item.kind === "message"
          ? zh
            ? "思考与消息"
            : "Reasoning and message"
          : zh
            ? "工具执行"
            : "Tool execution",
      embedded: true,
      content:
        item.kind === "message" ? (
          <VirtualTurn
            initialVisible={index >= segment.length - 3}
            pinned={item.message.id === live?.id}
          >
            <MessageView
              message={item.message}
              reasoningOpen={detail}
              live={
                item.message.id === live?.id &&
                running &&
                !live?.toolCalls?.length &&
                (!item.message.thinking || !live?.content)
              }
              intermediate
            />
          </VirtualTurn>
        ) : (
          <VirtualTurn
            estimate={64}
            initialVisible={index >= segment.length - 3}
            pinned={running && item.calls.some((call) => !results.has(call.id))}
          >
            <ProcessToolGroup
              item={item}
              results={results}
              running={running}
              zh={zh}
              definitions={definitions}
            />
          </VirtualTurn>
        ),
    }));
  return (
    <div className="process-turn">
      {identity &&
        (running || steps.some((step) => step.role === "assistant")) && (
          <AgentIdentity
            {...identity}
            className="conversation-agent-identity"
          />
        )}
      {(processSegments.before.length > 0 ||
        (!planCall &&
          (running ||
            stopped ||
            steps.some((message) => message.delegationReport)))) && (
        <ProcessActivity
          label={elapsed}
          status={
            planCall
              ? "complete"
              : running
                ? "running"
                : stopped
                  ? "denied"
                  : "complete"
          }
          collapseOnComplete={!detail}
          defaultOpen={detail || running || (stopped && !final?.content)}
          items={processSegments.before}
          renderItems={activityItems}
          results={results}
          running={running}
          definitions={definitions}
        >
          {compaction && (
            <div className={`process-compaction ${compaction}`} role="status">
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
              {zh ? "已停止" : "Stopped"}
            </p>
          )}
        </ProcessActivity>
      )}
      {submittedPlan && planCall && (
        <section
          className="plan-document"
          aria-label={zh ? "计划文档" : "Plan document"}
        >
          <header>
            <Lightbulb size={16} aria-hidden="true" />
            <span>{zh ? "计划" : "Plan"}</span>
            <PlanActions
              messageId={planCall.id}
              content={submittedPlan}
              onOpen={() =>
                panels.openPlan(
                  planCall.id,
                  planDocumentTitle(submittedPlan, zh ? "计划" : "Plan"),
                  submittedPlan,
                )
              }
            />
          </header>
          <div className="plan-document-preview">
            <MessageView
              message={{
                id: planCall.id,
                role: "assistant",
                content: submittedPlan,
                createdAt: "",
              }}
              intermediate
            />
          </div>
        </section>
      )}
      {planCall && (
        <div className="plan-approval-timeline">
          <ToolTimeline
            calls={[planCall]}
            results={results}
            running={running}
            {...(definitions ? { definitions } : {})}
            initiallyExpanded
          />
        </div>
      )}
      {processSegments.after.length > 0 && (
        <ProcessActivity
          label={zh ? "执行过程" : "Execution"}
          status={running ? "running" : stopped ? "denied" : "complete"}
          collapseOnComplete={!detail}
          defaultOpen={detail || running}
          items={processSegments.after}
          renderItems={activityItems}
          results={results}
          running={running}
          definitions={definitions}
        />
      )}
      {final?.content &&
        (proposedPlan ? (
          <section
            className="plan-document"
            aria-label={zh ? "计划文档" : "Plan document"}
          >
            <header>
              <Lightbulb size={16} aria-hidden="true" />
              <span>{zh ? "计划" : "Plan"}</span>
              <PlanActions
                messageId={final.id}
                content={proposedPlan}
                onOpen={() =>
                  panels.openPlan(
                    final.id,
                    planDocumentTitle(proposedPlan, zh ? "计划" : "Plan"),
                    proposedPlan,
                  )
                }
              />
            </header>
            <div className="plan-document-preview">
              <MessageView
                message={{ ...final, content: proposedPlan, thinking: "" }}
                onQuote={onQuote}
                bookmarks={bookmarks}
                deletion={deletion}
                after={turnAttachments}
              />
            </div>
          </section>
        ) : (
          <MessageView
            message={{
              ...final,
              thinking: "",
            }}
            onQuote={onQuote}
            bookmarks={bookmarks}
            deletion={deletion}
            after={turnAttachments}
          />
        ))}
      {live?.content && liveFinalAnswer && (
        <MessageView
          message={{ ...live, thinking: "" }}
          live={running}
          after={!final?.content ? turnAttachments : undefined}
        />
      )}
      <ConversationImages
        calls={items.flatMap((item) =>
          item.kind === "tools" ? item.calls : [],
        )}
        results={results}
        running={running}
        zh={zh}
      />
      {!final?.content &&
        !(live?.content && liveFinalAnswer) &&
        turnAttachments}
    </div>
  );
});
