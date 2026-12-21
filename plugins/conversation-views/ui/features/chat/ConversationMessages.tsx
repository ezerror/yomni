import { useInputPreferences } from "@yomni/ui-runtime/preference-storage";
import { displayMessageContent, officeDelivery } from "@yomni/plugin-sdk/conversation-content";
import { applicationServices } from "@yomni/plugin-sdk/application-clients";
import type { ConversationWorkflowSnapshot as Conversation } from "@yomni/contracts/conversation-workflow";
import { committedDraft } from "./process-render-identity";
import { ColdTranscript } from "./virtual-turn-observer";
import { VirtualTurn } from "./VirtualTurn";
import { ProcessActivity } from "./ProcessActivity";
import { useProcessElapsed } from "./use-process-elapsed";
import { memo, useContext, useMemo, useRef, useState } from "react";
import { LoaderCircle, CheckCheck, GitBranch } from "@yomni/ui/icons";
import { Button } from "@yomni/ui/primitives";
import { useLabel } from "@yomni/ui/provider";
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
  compactActivity,
  groupTurns,
  isLiveFinalAnswer,
  projectConversationProcess,
  type ProcessItem,
} from "./processProjection";
export { groupTurns } from "./processProjection";
import { indexToolResults, toolFilePaths } from "./toolPresentation";
import { ToolExecutionFilePaths } from "@yomni/ui/tool-execution";
import "./process-timeline.css";
import "./setup-activity.css";
import { ArtifactCard } from "@yomni/ui/agent-tool-results";
import { PluginMessageAttachments, usePluginUi, usePanelReader } from "@yomni/ui-runtime";
import { messagePluginAttachments } from "../../content/plugin-message-attachments";
import type { ConversationFindMatch } from "./conversation-find-documents";
import {
  ConversationDisclosureContext,
  conversationDisclosure,
} from "./conversation-disclosure";

export const ConversationMessages = memo(function ConversationMessages({
  sessionId,
  workMode,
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
  interruption,
  stopped: stoppedByHost = false,
  failed: failedByHost = false,
  runMetrics,
  goal,
}: {
  sessionId?: string | undefined;
  workMode?: Conversation["workMode"];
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
  interruption?: import("@yomni/contracts").RunInterruption | undefined;
  stopped?: boolean;
  failed?: boolean;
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
  const { tools, toolsReady } = usePluginUi({ select: "tools" });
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
        previous.interruption === turn.interruption &&
        previous.steps.length === turn.steps.length &&
        previous.steps.every((message, index) => message === turn.steps[index])
        ? previous
        : turn;
    });
    previousTurns.current = next;
    return next;
  }, [messages]);
  // A long final answer can fill the entire first viewport. Mount just that
  // turn on a foreground open. The visibility observer fills any shortfall
  // before handoff, then prepares the scroll buffer after the first paint.
  const cold = useContext(ColdTranscript);
  const last = turns.at(-1)?.steps.at(-1);
  const initialTurns = useMemo(() => {
    if (!cold || last?.role !== "assistant" || last.toolCalls?.length) return 4;
    const tail = last.content;
    const multiline = tail.length >= 400 && tail.split("\n", 13).length >= 13;
    if (tail.length >= 1200 || (multiline && tail.length >= 800)) return 1;
    return multiline ? 2 : 4;
  }, [cold, last]);
  const interruptedTurn = interruption && (
    turns.find((turn) => turn.id === interruption.startMessageId) ?? turns.at(-1)
  );
  if (!turns.length && !live && running)
    return <StartupStatus />;
  if (!turns.length && live)
    return (
      <ConversationDisclosureContext.Provider value={disclosure}>
        <ProcessTurn
          workMode={workMode}
          sessionId={sessionId}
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
          <VirtualTurn
            estimate={turn.user ? 260 : 160}
            placeholder={turn.user && (
              <div data-message-id={turn.user.id} data-message-role="user">
                <span data-slot="message-content" hidden>
                  {displayMessageContent(turn.user).slice(0, 256)}
                </span>
              </div>
            )}
            initialVisible={index >= turns.length - initialTurns}
            pinned={
              index === turns.length - 1 ||
              (!!sourceMessageId && turn.user?.id === sourceMessageId) ||
              (!!readingMessageId && turn.user?.id === readingMessageId) ||
              turn.steps.some(
                (message) =>
                  message.id === sourceMessageId ||
                  message.id === readingMessageId,
              )
            }
          >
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
            <ProcessTurn
              workMode={workMode}
              sessionId={sessionId}
              turnId={turn.id}
              identity={turn.user?.turnAgent ? { name: turn.user.turnAgent.name } : identity}
              detail={detail}
              deletion={deletion}
              bookmarks={bookmarks}
              onQuote={onQuote}
              definitions={definitions}
              runMetrics={index === turns.length - 1 ? runMetrics : undefined}
              interruption={
                (turn === interruptedTurn ? interruption?.status : undefined) ??
                turn.interruption
              }
              stopped={index === turns.length - 1 && stoppedByHost}
              failed={index === turns.length - 1 && failedByHost}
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
          </VirtualTurn>
        </section>
      ))}
    </ConversationDisclosureContext.Provider>
  );
});

function StartupStatus() {
  const label = useLabel();
  return <p className="process-startup-status" role="status">{label("正在启动聊天", "Starting chat")}</p>;
}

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
function DeliveredFiles({ files }: { files: readonly import("@yomni/contracts").ConversationArtifact[] }) {
  const readPanels = usePanelReader();
  return <div className="yomni-artifact-list">
    {files.map(({ path, title }, index) => (
      <ArtifactCard key={index + path} path={path} title={title}
        onOpen={() => readPanels().openFile(path, title ?? "")} />
    ))}
  </div>;
}

const ProcessTurn = memo(function ProcessTurn({
  sessionId,
  workMode,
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
  interruption,
  stopped: stoppedByHost = false,
  failed: failedByHost = false,
  runMetrics,
}: {
  sessionId?: string | undefined;
  workMode?: Conversation["workMode"];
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
  interruption?: import("@yomni/contracts").RunInterruption["status"] | undefined;
  stopped?: boolean;
  failed?: boolean;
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
  const pendingActivity = useMemo(
    () => (liveActivity ?? []).filter(
      (message) => !steps.some((step) => step.id === message.id),
    ),
    [steps, liveActivity],
  );
  const pendingIds = new Set(pendingActivity.map((message) => message.id));
  const { tools: showTools } = useInputPreferences();
  const { items: processItems, final, last } = useMemo(
    () => projectConversationProcess(steps, running, live, pendingActivity),
    [steps, live, pendingActivity, running],
  );
  // Older turns may have delivered only the last link. Re-project the saved
  // response without modifying history or discarding explicit attachments.
  const delivery = useMemo(() => {
    if (!final || final.role !== "assistant" || running ||
        (!final.artifacts?.length && workMode !== "office") ||
        !/<\s*\/?\s*br\s*\/?\s*>/i.test(final.content)) return;
    const parsed = officeDelivery(final.content);
    if (!parsed.artifacts?.length) return;
    if (final.artifacts?.some(file => !parsed.artifacts?.some(f => f.path === file.path))) return;
    return parsed;
  }, [final, running, workMode]);
  const finalView = useMemo(
    () => (final ? { ...final, content: delivery?.artifactBody ?? final.artifactBody ?? final.content, thinking: "" } : undefined),
    [final, delivery],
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
  // Live interactions, search targets and generated previews must remain reachable.
  const filtered = useMemo(
    () => showTools ? processItems : processItems.filter((item) =>
      item.kind !== "tools" || item.calls.some((call) =>
        call.id === findMatch?.toolCallId ||
        call.cliActivity?.kind === "image-view" ||
        (running && !results.has(call.id)),
      ),
    ),
    [showTools, processItems, findMatch?.toolCallId, running, results],
  );
  const activeThought = running && live?.thinking && !live.content && !live.toolCalls?.length
    ? live.id : undefined;
  const items = useMemo(() => compactActivity(filtered, activeThought), [filtered, activeThought]);
  const filePaths = useMemo(
    () => toolFilePaths(items.flatMap((item) => item.kind === "tools" ? item.calls : []), results, definitions),
    [items, results, definitions],
  );
  const office = workMode === "office";
  const attachments = useMemo(
    () => steps.flatMap(step => messagePluginAttachments(step, office)),
    [steps, office],
  );
  const artifacts = useMemo(() => steps.flatMap(step => step.id === final?.id && delivery?.artifacts ? delivery.artifacts : step.artifacts ?? []), [steps, final, delivery]);
  const turnAttachments = attachments.length || artifacts.length ? (
    <>
      {artifacts.length > 0 && <DeliveredFiles files={artifacts} />}
      {attachments.length > 0 && <PluginMessageAttachments items={attachments} />}
    </>
  ) : undefined;
  const stopped = !running && (
    interruption !== undefined || stoppedByHost || last?.outcome === "cancelled" ||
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
    durationMs: metrics?.durationMs ?? (!running
      ? steps.findLast((message) => message.turnDurationMs !== undefined)?.turnDurationMs
      : undefined),
    running,
    zh,
  });
  const failed = !running && !stopped && (failedByHost || last?.outcome === "failed");
  const starting = running && !items.length && !liveFinalAnswer && !final && !compaction;
  const hasActivity = items.length > 0 || running || failed ||
    !!compaction || steps.some((message) => message.delegationReport);
  const activityLabel = i18n.t(failed ? "tools.activity.failed" : "tools.activity.title", { ns: "core" });
  const activityItems = (segment: readonly ProcessItem[], failuresOnly: boolean) =>
    segment.map((item, index) => {
      const matchingMessage =
        item.kind === "message" &&
        findMatch?.messageId === item.message.id &&
        findMatch.part === (item.message.thinking ? "reasoning" : "progress")
          ? findMatch
          : undefined;
      const thought = item.kind === "tools" ? item.thoughts[0] : undefined;
      const thoughtMatch = item.kind === "tools" && findMatch?.part === "reasoning" &&
        item.thoughts.some(part => part.id === findMatch.messageId) ? findMatch : undefined;
      const toolTarget = findMatch;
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
                sessionId={sessionId}
                message={item.message}
                reasoningId={item.message.thinking
                  ? identities.current.get(item.message.id) ?? item.message.id
                  : undefined}
                reasoningOpen={detail || undefined}
                reasoningMatch={matchingMessage?.part === "reasoning" ? matchingMessage : undefined}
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
              pinned={!!matchingTool || !!thoughtMatch || (running && item.calls.some((call) => !results.has(call.id)))}
            >
              <ProcessToolGroup
                initiallyExpanded={failuresOnly}
                sessionId={sessionId}
                item={item}
                results={results}
                running={running}
                currentActivity={running && !liveFinalAnswer && item === items.at(-1)}
                zh={zh}
                definitions={definitions}
                revealTool={matchingTool}
                revealThought={thoughtMatch}
                reasoning={thought && (
                  <MessageView
                    sessionId={sessionId}
                    message={thought}
                    reasoningParts={item.thoughts}
                    reasoningId={identities.current.get(thought.id) ?? thought.id}
                    reasoningOpen={detail || undefined}
                    reasoningMatch={thoughtMatch}
                    intermediate
                  />
                )}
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
      {starting ? <StartupStatus /> : hasActivity && (
        <ToolExecutionFilePaths paths={filePaths}>
          <ProcessActivity
            turnId={turnId}
            finalStarted={liveFinalAnswer}
            findMatch={findMatch}
            label={activityLabel}
            elapsed={elapsed}
            status={running ? "running" : failed ? "failed" : stopped ? "denied" : "complete"}
            collapseOnComplete={!detail}
            compact={office && !detail}
            defaultOpen={detail || (!office && running) || ((stopped || failed) && !final?.content)}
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
              </div>
            )}
          </ProcessActivity>
        </ToolExecutionFilePaths>
      )}
      {finalView?.content && (
        <MessageView
          message={finalView}
          sourceTarget={sourceIsFinal}
          onQuote={onQuote}
          bookmarks={bookmarks}
          deletion={deletion}
          after={turnAttachments}
          showOutcome={!stopped}
        />
      )}
      {live?.content && liveFinalAnswer && liveFinalView && (
        <MessageView
          message={liveFinalView}
          live={running}
          after={!final?.content ? turnAttachments : undefined}
        />
      )}
      {!finalView?.content &&
        !(live?.content && liveFinalAnswer) &&
        turnAttachments}
      {stopped && (!hasActivity || interruption === "interrupted") && (
        <p className="process-interruption" role="status">
          {i18n.t(
            interruption === "interrupted" ? "conversation.recoveryTitle" : "tools.activity.stopped",
            { ns: "core" },
          )}
        </p>
      )}
    </div>
  );
});
