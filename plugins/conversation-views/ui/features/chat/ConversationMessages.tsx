import { applicationServices } from "@yomni/plugin-sdk/application-clients";
import type { ConversationWorkflowSnapshot as Conversation } from "@yomni/contracts/conversation-workflow";
import { committedDraft } from "./process-render-identity";
import { VirtualTurn } from "./VirtualTurn";
import { ProcessActivity } from "./ProcessActivity";
import { useProcessElapsed } from "./use-process-elapsed";
import { memo, useMemo, useRef, useState } from "react";
import { LoaderCircle, CheckCheck, GitBranch } from "@yomni/ui/icons";
import { Button } from "@yomni/ui/primitives";
import {
  AgentIdentity,
  type AgentIdentityProps,
} from "@yomni/ui/agent-identity";
import { useTranslation } from "react-i18next";
import type { ChatMessage, ToolDefinition } from "@yomni/contracts";
import { MessageView, type MessageBookmarks } from "./MessageView";
import type { MessageDeletionContext } from "./DeleteMessageTurn";
import { ProcessToolGroup } from "./ProcessToolGroup";
import {
  groupTurns,
  isLiveFinalAnswer,
  projectProcess,
  type ProcessItem,
} from "./processProjection";
export { groupTurns } from "./processProjection";
import { indexToolResults, toolFilePaths } from "./toolPresentation";
import { ToolExecutionFilePaths } from "@yomni/ui/tool-execution";
import "./process-timeline.css";
import "./setup-activity.css";
import { PluginMessageAttachments, usePluginUi } from "@yomni/ui-runtime";
import { messagePluginAttachments } from "../../content/plugin-message-attachments";
import type { ConversationFindMatch } from "./conversation-find-documents";
import {
  ConversationDisclosureContext,
  conversationDisclosure,
} from "./conversation-disclosure";

export const ConversationMessages = memo(function ConversationMessages({
  disclosureScope,
  identity,
  detail = false,
  deletion,
  bookmarks,
  onQuote,
  sourceMessageId,
  readingMessageId,
  activityFindMatch,
  messages,
  live,
  liveActivity,
  running = false,
  liveResults,
  compaction,
  definitions: suppliedDefinitions,
  stopped: stoppedByHost = false,
  runMetrics,
  goal,
}: {
  disclosureScope?: string | undefined;
  goal?: Conversation["goal"];
  identity?: AgentIdentityProps | undefined;
  detail?: boolean;
  bookmarks?: MessageBookmarks | undefined;
  deletion?: MessageDeletionContext | undefined;
  onQuote?:
    | ((
        message: ChatMessage,
        mode?: "quote" | "restore" | "branch" | "edit" | "regenerate",
      ) => unknown | Promise<unknown>)
    | undefined;
  sourceMessageId?: string | undefined;
  readingMessageId?: string | undefined;
  activityFindMatch?: ConversationFindMatch | undefined;
  stopped?: boolean;
  runMetrics?: import("@yomni/contracts").RunMetrics | undefined;
  messages: readonly ChatMessage[];
  live?: ChatMessage | undefined;
  liveActivity?: readonly ChatMessage[] | undefined;
  running?: boolean;
  liveResults?: ReadonlyMap<string, ChatMessage> | undefined;
  compaction?: "running" | "completed" | undefined;
  definitions?: readonly ToolDefinition[] | undefined;
}) {
  const { i18n } = useTranslation();
  const { tools, toolsReady } = usePluginUi();
  const definitions = suppliedDefinitions ?? (toolsReady ? tools : undefined);
  const disclosure = useMemo(
    () => conversationDisclosure(disclosureScope),
    [disclosureScope],
  );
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
      <ConversationDisclosureContext.Provider value={disclosure}>
        <ProcessTurn
          identity={identity}
          detail={detail}
          deletion={deletion}
          bookmarks={bookmarks}
          onQuote={onQuote}
          definitions={definitions}
          steps={[]}
          live={live}
          liveActivity={liveActivity}
          running={running}
          compaction={compaction}
          liveResults={liveResults}
        />
      </ConversationDisclosureContext.Provider>
    );
  return (
    <ConversationDisclosureContext.Provider value={disclosure}>
      {turns.map((turn, index) => (
        <section className="conversation-turn" key={turn.id}>
          {turn.user && (
            <div>
              <MessageView
                canEdit={index === turns.length - 1 && !running}
                message={turn.user}
                sourceTarget={turn.user.id === sourceMessageId}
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
          <VirtualTurn
            initialVisible={index >= turns.length - 4}
            pinned={
              index === turns.length - 1 ||
              (!!readingMessageId && turn.user?.id === readingMessageId) ||
              turn.steps.some(
                (message) =>
                  message.id === sourceMessageId ||
                  message.id === readingMessageId,
              )
            }
          >
            <ProcessTurn
              turnId={turn.id}
              identity={identity}
              detail={detail}
              deletion={deletion}
              bookmarks={bookmarks}
              onQuote={onQuote}
              definitions={definitions}
              runMetrics={index === turns.length - 1 ? runMetrics : undefined}
              stopped={index === turns.length - 1 && stoppedByHost}
              steps={turn.steps}
              source={
                sourceMessageId
                  ? turn.steps.find((message) => message.id === sourceMessageId)
                  : undefined
              }
              findMatch={
                activityFindMatch &&
                (turn.id === activityFindMatch.messageId ||
                  turn.steps.some((message) => message.id === activityFindMatch.messageId))
                  ? activityFindMatch
                  : undefined
              }
              live={index === turns.length - 1 ? live : undefined}
              liveActivity={
                index === turns.length - 1 ? liveActivity : undefined
              }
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
    </ConversationDisclosureContext.Provider>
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
        await applicationServices().runs.continueWithoutWorkspacePreparation(
          activity.runId,
        );
      else await applicationServices().runs.cancel(activity.runId);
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
  turnId,
  identity,
  detail = false,
  deletion,
  bookmarks,
  onQuote,
  steps,
  source,
  findMatch,
  live,
  liveActivity,
  running,
  liveResults,
  compaction,
  definitions,
  stopped: stoppedByHost = false,
  runMetrics,
}: {
  turnId?: string;
  identity?: AgentIdentityProps | undefined;
  detail?: boolean;
  bookmarks?: MessageBookmarks | undefined;
  deletion?: MessageDeletionContext | undefined;
  onQuote?:
    | ((
        message: ChatMessage,
        mode?: "quote" | "restore" | "branch" | "edit" | "regenerate",
      ) => unknown | Promise<unknown>)
    | undefined;
  stopped?: boolean;
  runMetrics?: import("@yomni/contracts").RunMetrics | undefined;
  steps: readonly ChatMessage[];
  source?: ChatMessage | undefined;
  findMatch?: ConversationFindMatch | undefined;
  live?: ChatMessage | undefined;
  liveActivity?: readonly ChatMessage[] | undefined;
  running: boolean;
  liveResults?: ReadonlyMap<string, ChatMessage> | undefined;
  compaction?: "running" | "completed" | undefined;
  definitions?: readonly ToolDefinition[] | undefined;
}) {
  const { i18n } = useTranslation();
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
  const liveProcess = live
    ? {
        ...live,
        content: liveFinalAnswer ? "" : live.content,
        toolCalls:
          live.toolCalls?.filter((call) => !savedCallIds.has(call.id)) ?? [],
      }
    : undefined;
  const pendingActivity = (liveActivity ?? []).filter(
    (message) => !steps.some((step) => step.id === message.id),
  );
  const pendingIds = new Set(pendingActivity.map((message) => message.id));
  const { items, final, last } = useMemo(() => {
    const process = [...steps, ...pendingActivity];
    if (liveProcess) {
      const orderedCalls = (liveProcess.toolCalls ?? []).filter(
        (call) => call.activityOrder !== undefined,
      );
      for (const call of orderedCalls)
        process.push({
          ...liveProcess,
          id: `${call.id}:call`,
          activityOrder: call.activityOrder!,
          content: "",
          thinking: "",
          toolCalls: [call],
        });
      process.push({
        ...liveProcess,
        toolCalls:
          liveProcess.toolCalls?.filter(
            (call) => call.activityOrder === undefined,
          ) ?? [],
      });
    }
    return projectProcess(process, running);
  }, [steps, live, liveActivity, running]);
  const finalView = useMemo(
    () => (final ? { ...final, thinking: "" } : undefined),
    [final],
  );
  const sourceIsFinal =
    !!source &&
    source.id === finalView?.id &&
    !!finalView.content &&
    !finalView.delegationReport;
  const liveFinalView = useMemo(
    () => (live ? { ...live, thinking: "" } : undefined),
    [live],
  );
  const results = useMemo(
    () => new Map([...indexToolResults(steps), ...(liveResults ?? [])]),
    [steps, liveResults],
  );
  const filePaths = useMemo(
    () => toolFilePaths(items.flatMap((item) => item.kind === "tools" ? item.calls : []), results, definitions),
    [items, results, definitions],
  );
  const attachments = useMemo(
    () => steps.flatMap(messagePluginAttachments),
    [steps],
  );
  const turnAttachments = useMemo(
    () =>
      attachments.length ? (
        <PluginMessageAttachments items={attachments} />
      ) : undefined,
    [attachments],
  );
  const firstSummary = items.find(
    (item) =>
      item.kind === "message" &&
      item.message.activityOrder !== undefined &&
      item.message.thinking,
  );
  const stopped = !running && (
    stoppedByHost || last?.outcome === "cancelled" ||
    // Older native runs only saved the cancelled tool result.
    (!final && last?.sourceRunId !== undefined && steps.some(
      (step) => step.role === "tool" && step.outcome === "cancelled" &&
        step.sourceRunId === last.sourceRunId,
    ))
  );
  const metrics = running
    ? live?.metrics ?? runMetrics ?? last?.metrics
    : last?.metrics ?? (stopped ? undefined : runMetrics);
  const elapsed = useProcessElapsed({
    durationMs: metrics?.durationMs,
    running,
    zh,
  });
  const stoppedLabel = zh ? "已停止" : "Stopped";
  const activityLabel = stopped
    ? [stoppedLabel, elapsed].filter(Boolean).join(" · ")
    : elapsed ?? (zh ? "运行过程" : "Work activity");
  const activityItems = (
    segment: readonly ProcessItem[],
    inspection?: { toolCallId: string },
  ) =>
    segment.map((item, index) => {
      const matchingMessage =
        item.kind === "message" &&
        findMatch?.messageId === item.message.id &&
        findMatch.part === (item.message.thinking ? "reasoning" : "progress")
          ? findMatch
          : undefined;
      const toolTarget = inspection ?? findMatch;
      const matchingTool =
        item.kind === "tools" && toolTarget?.toolCallId &&
        item.calls.some((call) => call.id === toolTarget.toolCallId)
          ? toolTarget
          : undefined;
      return {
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
              pinned={
                item.message.id === live?.id || pendingIds.has(item.message.id) ||
                !!matchingMessage
              }
            >
              <MessageView
                message={item.message}
                reasoningOpen={detail || item.message.activityOrder !== undefined}
                reasoningMatch={matchingMessage?.part === "reasoning" ? matchingMessage : undefined}
                summaryMetrics={
                  item === firstSummary && !running ? metrics : undefined
                }
                live={
                  pendingIds.has(item.message.id) ||
                  (item.message.id === live?.id &&
                    running &&
                    !live?.toolCalls?.length &&
                    (!item.message.thinking || !live?.content))
                }
                intermediate
              />
            </VirtualTurn>
          ) : (
            <VirtualTurn
              estimate={64}
              initialVisible={index >= segment.length - 3}
              pinned={!!matchingTool || (running && item.calls.some((call) => !results.has(call.id)))}
            >
              <ProcessToolGroup
                item={item}
                results={results}
                running={running}
                zh={zh}
                definitions={definitions}
                revealTool={matchingTool}
              />
            </VirtualTurn>
          ),
      };
    });
  return (
    <div className="process-turn">
      {source && !sourceIsFinal && (
        <aside
          data-source-target
          data-message-id={source.id}
          tabIndex={-1}
          aria-label={zh ? "来源消息" : "Source message"}
        >
          <strong>{zh ? "来源消息" : "Source message"}</strong>
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            {source.content}
          </pre>
        </aside>
      )}
      {identity &&
        (running || steps.some((step) => step.role === "assistant")) && (
          <AgentIdentity
            {...identity}
            className="conversation-agent-identity"
          />
        )}
      {(items.length > 0 ||
        running ||
        stopped ||
        steps.some((message) => message.delegationReport)) && (
        <ToolExecutionFilePaths paths={filePaths}>
          <ProcessActivity
            turnId={turnId}
            findMatch={findMatch}
            label={activityLabel}
            status={running ? "running" : stopped ? "denied" : "complete"}
            collapseOnComplete={!detail}
            defaultOpen={detail || running || (stopped && !final?.content)}
            items={items}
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
              <p className="process-stopped" role="status">{activityLabel}</p>
            )}
          </ProcessActivity>
        </ToolExecutionFilePaths>
      )}
      {final?.content && finalView && (
        <MessageView
          message={finalView}
          sourceTarget={sourceIsFinal}
          onQuote={onQuote}
          bookmarks={bookmarks}
          deletion={deletion}
          after={turnAttachments}
        />
      )}
      {live?.content && liveFinalAnswer && liveFinalView && (
        <MessageView
          message={liveFinalView}
          live={running}
          after={!final?.content ? turnAttachments : undefined}
        />
      )}
      {!final?.content &&
        !(live?.content && liveFinalAnswer) &&
        turnAttachments}
    </div>
  );
});
