import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useLayoutEffect,
} from "react";
import { AppMark } from "../../app/AppMark";
import {
  ChatComposerDock,
  ChatEmptyState,
  ChatMessageList,
  ChatStage,
  ChatTopbar,
  ChatToolbarButton,
} from "@modera/ui";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type {
  Conversation,
  ModelProfile,
  ModelSelection,
} from "@modera/contracts";
import { localizeMetadata } from "@modera/contracts";
import { ChatComposer } from "./ChatComposer";
import { modelAvailable } from "./model-availability";
import { conversationMetrics } from "./conversationMetrics";
import { RunStatistics } from "./RunStatistics";
import { emptyStream, type StreamState } from "./useRunStreams";
import { ToolApprovals } from "./ToolApprovals";
import { ConversationMessages } from "./ConversationMessages";
import { MessagesSquare, PanelRight, Sparkles } from "lucide-react";
import { usePanels } from "../panels/PanelProvider";
import {
  PluginComposerSlot,
  PluginOverlaySlot,
} from "../plugin-ui/PluginComposerSlot";
import { PluginHeaderSlot } from "../plugin-ui/PluginHeaderSlot";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";
import { ConversationStage } from "./ConversationStage";
import { ToolTimeline } from "./ToolTimeline";

interface Props {
  readonly sourceTarget?:
    { sessionId: string; messageId: string; key: number } | undefined;
  readonly streams: Record<string, StreamState>;
  readonly selection: ModelSelection;
  readonly onSelection: (value: ModelSelection) => void;
  readonly draftGeneration: number;
  readonly onSend: (
    content: string,
    selection: ModelSelection,
    attachmentIds?: readonly string[],
  ) => Promise<void>;
  readonly conversation: Conversation | null;
  readonly profiles: readonly ModelProfile[];
  readonly onOpenSettings: () => void;
}

export function ChatWorkspace({
  sourceTarget,
  streams,
  selection,
  onSelection,
  draftGeneration,
  onSend,
  conversation,
  profiles,
  onOpenSettings,
}: Props): React.JSX.Element {
  const { t, i18n } = useTranslation("core");
  const panels = usePanels();
  const { descriptors, tools } = usePluginUi();
  const stageDescriptor = descriptors.find(
    (item) => item.slot === "conversation.stage" && item.stage,
  );
  const [stageMode, setStageMode] = useState(
    () => localStorage.getItem("modera.conversation-stage") === "on",
  );
  const stagePanel = descriptors.find(
    (item) =>
      item.stageId === stageDescriptor?.id &&
      item.owner === stageDescriptor?.owner &&
      item.slot === "panel",
  );
  const stageTab = panels.tabs.find(
    (tab) => tab.stageId === stageDescriptor?.id,
  );
  const stagePlacement = stageTab ? "sidebar" : "immersive";
  const embedded =
    !!stageDescriptor?.stage?.embedded && (stageMode || !!stageTab);
  const immersive = embedded && !stageTab && stageMode;
  const stageActive = (stageMode || !!stageTab) && !!stageDescriptor;
  const stageHome = useRef<HTMLElement>(null);
  const [stageElement] = useState(() => {
    const element = document.createElement("div");
    element.className = "stage-surface";
    return element;
  });
  const moveStage = (target: HTMLElement | null | undefined) => {
    if (!target || stageElement.parentElement === target) return;
    // Chromium state-preserving moves keep the iframe's browsing context and WebGL alive.
    if (stageElement.isConnected && "moveBefore" in target)
      (
        target as HTMLElement & {
          moveBefore(node: Node, child: Node | null): void;
        }
      ).moveBefore(stageElement, null);
    else target.appendChild(stageElement);
  };
  useLayoutEffect(() => {
    if (embedded)
      moveStage(
        stageTab
          ? panels.stageTargets.get(stageTab.stageId!)
          : stageHome.current,
      );
  }, [embedded, stageTab, panels.stageTargets]);
  const [composerCollapsed, setComposerCollapsed] = useState(false);
  const [stageModal, setStageModal] = useState(false);
  const [composerHeight, setComposerHeight] = useState(150);
  const composerRef = useRef<HTMLDivElement>(null);
  const setPlacement = (value: "immersive" | "sidebar") => {
    if (value === "sidebar" && stagePanel) {
      panels.open(
        stagePanel.id,
        localizeMetadata(stagePanel.launcher!, i18n.language).title,
      );
      setStageMode(false);
      localStorage.setItem("modera.conversation-stage", "off");
    } else if (value === "immersive") {
      moveStage(stageHome.current);
      if (stageTab) panels.close(stageTab.key);
      if (panels.visible) panels.toggle();
      setStageMode(true);
      localStorage.setItem("modera.conversation-stage", "on");
    }
  };
  useEffect(() => {
    const element = composerRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() =>
      setComposerHeight(element.offsetHeight + 28),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<
    readonly import("@modera/contracts").Attachment[]
  >([]);
  const [error, setError] = useState("");
  const [stageWaiting, setStageWaiting] = useState(false);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const messagesRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const readingHistory = useRef(false);
  const scrollToPending = useCallback(() => {
    const element = messagesRef.current;
    if (element && stickToBottom.current && !readingHistory.current)
      element.scrollTop = element.scrollHeight;
  }, []);
  const stream = streams[conversation?.id ?? ""] ?? emptyStream;
  const running = Boolean(stream.runId);
  const interactions = running
    ? stream.toolCalls.filter(
        (call) =>
          !stream.toolResults.has(call.id) &&
          tools.some(
            (tool) =>
              tool.id === call.name.replace(/-/g, "_") &&
              tool.executionKind === "interaction",
          ),
      )
    : [];
  const toggleStage = () => {
    if (stageTab) {
      setPlacement("immersive");
      return;
    }
    const next = !stageMode;
    setStageMode(next);
    localStorage.setItem("modera.conversation-stage", next ? "on" : "off");
  };
  const visibleMessages = useMemo(() => {
    const saved = conversation?.messages ?? [];
    const ids = new Set(saved.map((m) => m.id));
    return [
      ...saved,
      ...(stream.savedMessages ?? []).filter((m) => !ids.has(m.id)),
    ];
  }, [conversation?.messages, stream.savedMessages]);
  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setClock(Date.now()), 250);
    return () => clearInterval(timer);
  }, [running]);
  useEffect(() => {
    setError("");
    setInput("");
    setAttachments([]);
    stickToBottom.current = true;
    readingHistory.current = false;
  }, [conversation?.id, draftGeneration]);
  useEffect(() => {
    const element = messagesRef.current;
    if (element && stickToBottom.current && !readingHistory.current)
      element.scrollTop = element.scrollHeight;
  }, [conversation, stream.content, stream.thinking]);
  useEffect(() => {
    if (!sourceTarget || sourceTarget.sessionId !== conversation?.id) return;
    const target = messagesRef.current?.querySelector<HTMLElement>(
      "[data-source-target]",
    );
    if (!target) return;
    readingHistory.current = true;
    stickToBottom.current = false;
    target.scrollIntoView({ block: "center" });
    target.focus({ preventScroll: true });
  }, [sourceTarget, conversation?.id]);

  const cumulative = useMemo(
    () => conversationMetrics(conversation),
    [conversation],
  );

  async function send(override?: string): Promise<void> {
    const content = override ?? input;
    if (
      (!running && !modelAvailable(profiles, selection)) ||
      (!content.trim() && !attachments.length) ||
      pendingRef.current
    )
      return;
    pendingRef.current = true;
    setPending(true);
    setError("");
    const sendingAttachments = override === undefined ? attachments : [];
    if (override === undefined) {
      setInput("");
      setAttachments([]);
    }
    stickToBottom.current = true;
    readingHistory.current = false;
    try {
      if (running && stream.runId && conversation) {
        await window.modera.runs.enqueue({
          runId: stream.runId,
          sessionId: conversation.id,
          projectId: conversation.projectId,
          content,
          attachmentIds: sendingAttachments.map((item) => item.id),
        });
      } else
        await onSend(
          content,
          selection,
          sendingAttachments.map((item) => item.id),
        );
    } catch (cause) {
      if (override === undefined) {
        setInput(content);
        setAttachments(sendingAttachments);
      }
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }
  const liveMetrics = stream.metrics
    ? {
        ...stream.metrics,
        thinkingDurationMs:
          stream.metrics.thinkingDurationMs +
          (running &&
          stream.thinking &&
          !stream.content &&
          !stream.toolCalls.length
            ? Math.max(0, clock - stream.startedAt - stream.metrics.durationMs)
            : 0),
        durationMs: running
          ? Math.max(stream.metrics.durationMs, clock - stream.startedAt)
          : stream.metrics.durationMs,
      }
    : undefined;
  const liveMessage =
    running || stream.content || stream.thinking
      ? {
          id: "stream",
          ...(stream.messagePhase ? { phase: stream.messagePhase } : {}),
          role: "assistant" as const,
          content: stream.content,
          thinking: stream.thinking,
          toolCalls: stream.toolCalls,
          createdAt: "",
          ...(liveMetrics ? { metrics: liveMetrics } : {}),
        }
      : undefined;
  return (
    <section
      className={`workspace${immersive ? " immersive-stage" : ""}${stageModal && immersive ? " stage-modal-open" : ""}`}
      style={
        {
          "--stage-composer-width": `${stageDescriptor?.stage?.composerLayout?.width ?? 800}px`,
          "--stage-composer-compact-bottom": `${stageDescriptor?.stage?.composerLayout?.compactBottom ?? 18}px`,
          ...Object.fromEntries(
            Object.entries(stageDescriptor?.stage?.composerTheme ?? {}).flatMap(
              ([mode, values]) =>
                Object.entries(values).map(([name, value]) => [
                  `--stage-${name}-${mode}`,
                  value,
                ]),
            ),
          ),
        } as React.CSSProperties
      }
    >
      <ChatTopbar className="topbar" title={conversation?.title ?? t("conversation.new")} actions={<>
          <PluginHeaderSlot />
          <PluginOverlaySlot />
          {stageDescriptor?.stage && (
            <ChatToolbarButton
              className="stage-toggle"
              aria-pressed={stageActive}
              title={
                stageMode
                  ? i18n.language.startsWith("zh")
                    ? "切换到标准对话"
                    : "Switch to standard chat"
                  : localizeMetadata(stageDescriptor.stage, i18n.language).title
              }
              onClick={toggleStage}
            >
              {stageMode ? (
                <MessagesSquare size={16} />
              ) : stageDescriptor.stage.image ? (
                <img
                  src={stageDescriptor.stage.image}
                  width={21}
                  height={21}
                  alt=""
                />
              ) : (
                <Sparkles size={16} />
              )}
              <span>
                {stageMode
                  ? i18n.language.startsWith("zh")
                    ? "标准对话"
                    : "Standard"
                  : localizeMetadata(stageDescriptor.stage, i18n.language)
                      .title}
              </span>
            </ChatToolbarButton>
          )}
          {!panels.visible && (
            <ChatToolbarButton
              className="panel-toggle"
              aria-label={
                i18n.language.startsWith("zh") ? "切换侧栏" : "Toggle sidebar"
              }
              aria-expanded={panels.visible}
              onClick={panels.toggle}
            >
              <PanelRight size={17} />
            </ChatToolbarButton>
          )}
      </>} />
      {embedded && stageDescriptor && (
        <aside
          ref={stageHome}
          className="embedded-stage-region"
          style={{ display: immersive ? undefined : "none" }}
          aria-label={
            localizeMetadata(stageDescriptor.stage!, i18n.language).title
          }
        >
          {createPortal(
            <ConversationStage
              descriptor={stageDescriptor}
              sessionId={conversation?.id ?? ""}
              contextId={`${conversation?.id ?? "draft"}:${draftGeneration}`}
              placement={stagePlacement}
              composerHeight={immersive ? composerHeight : 0}
              onPlacement={setPlacement}
              onModal={setStageModal}
              messages={visibleMessages}
              live={liveMessage}
              stream={stream}
              waiting={stageWaiting || !!interactions.length}
              error={error || stream.error}
            />,
            stageElement,
          )}
        </aside>
      )}
      <ChatStage
        className={
          immersive || (stageActive && !embedded)
            ? "messages stage-mode"
            : "messages"
        }
        ref={messagesRef}
        onClickCapture={(event) => {
          if (
            (event.target as Element).closest(
              "summary, .mu-agent-reasoning > button, .mu-agent-activity-toggle, .process-group-toggle, .mu-tool-execution-summary",
            )
          )
            readingHistory.current = true;
        }}
        onWheel={(event) => {
          const el = messagesRef.current;
          if (event.deltaY < 0) readingHistory.current = true;
          else if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 80)
            readingHistory.current = false;
        }}
        onScroll={() => {
          const element = messagesRef.current;
          if (element)
            stickToBottom.current =
              element.scrollHeight - element.scrollTop - element.clientHeight <
              80;
        }}
      >
        {stageActive && !embedded && stageDescriptor?.stage ? (
          <ConversationStage
            key={`${conversation?.id ?? "draft"}:${stageDescriptor.id}`}
            descriptor={stageDescriptor}
            sessionId={conversation?.id ?? ""}
            messages={visibleMessages}
            live={liveMessage}
            stream={stream}
            waiting={stageWaiting}
            error={error || stream.error}
            contextId={conversation?.id ?? "draft"}
            placement="immersive"
            composerHeight={0}
            onPlacement={setPlacement}
            onModal={setStageModal}
          />
        ) : !immersive ? (
          <ChatMessageList className="standard-conversation">
            {!conversation?.messages.length && !running && (
              <ChatEmptyState
                className="empty-state"
                icon={<AppMark />}
                title={t("conversation.emptyTitle")}
                description={t("conversation.emptyDescription")}
              />
            )}
            <ConversationMessages
              sourceMessageId={
                sourceTarget?.sessionId === conversation?.id
                  ? sourceTarget?.messageId
                  : undefined
              }
              runMetrics={running ? liveMetrics : conversation?.run?.metrics}
              stopped={conversation?.run?.status === "cancelled"}
              messages={visibleMessages}
              running={running}
              liveResults={stream.toolResults}
              compaction={stream.compaction}
              live={liveMessage}
            />
            <ToolApprovals
              onWaitingChange={setStageWaiting}
              {...(conversation ? { sessionId: conversation.id } : {})}
              onPendingChange={scrollToPending}
            />
            {running &&
              !stream.content &&
              !stream.thinking &&
              !stream.toolCalls.length && (
                <p className="waiting">{t("conversation.waiting")}</p>
              )}
            {(error || stream.error) && (
              <p role="alert" className="run-error">
                {t("conversation.error")}：{error || stream.error}
              </p>
            )}
            {cumulative && !running && (
              <RunStatistics metrics={cumulative} cumulative />
            )}
          </ChatMessageList>
        ) : null}
        {immersive && !!interactions.length && (
          <div className="stage-interactions">
            <ToolTimeline
              calls={interactions}
              results={stream.toolResults}
              running
              initiallyExpanded
            />
          </div>
        )}
        {immersive && (
          <ToolApprovals
            onWaitingChange={setStageWaiting}
            {...(conversation ? { sessionId: conversation.id } : {})}
            onPendingChange={scrollToPending}
          />
        )}
      </ChatStage>
      {conversation?.toolExecution && !running && (
        <div className="execution-recovery" role="status">
          <strong>{t("conversation.recoveryTitle")}</strong>
          <p>
            {t("conversation.recoveryHelp", {
              saved: conversation.toolExecution.results.length,
              total:
                conversation.toolExecution.assistant.toolCalls?.length ?? 0,
            })}
          </p>
          <button
            type="button"
            disabled={pending || !selection.profileId || !selection.model}
            onClick={() => void send(t("conversation.recoveryInstruction"))}
          >
            {t("conversation.recoveryContinue")}
          </button>
        </div>
      )}
      {running && stream.pause && stream.pause !== "running" && (
        <p className="waiting" role="status">
          {t(
            stream.pause === "paused"
              ? "conversation.paused"
              : "conversation.pauseRequested",
          )}
        </p>
      )}
      {!!conversation?.pendingInputs?.length && (
        <div className="waiting" role="status">
          <strong>{t("conversation.queuedInput")}</strong>
          {conversation.pendingInputs.map((message) => (
            <p key={message.id}>{message.content}</p>
          ))}
        </div>
      )}
      <ChatComposerDock
        className={`composer-with-accessory${immersive && composerCollapsed ? " composer-collapsed" : ""}`}
        ref={composerRef}
      >
        {immersive && (
          <div className="stage-composer-handle">
            <button
              type="button"
              aria-expanded={!composerCollapsed}
              onClick={() => setComposerCollapsed((value) => !value)}
            >
              {i18n.language.startsWith("zh")
                ? composerCollapsed
                  ? "展开输入"
                  : "收起输入"
                : composerCollapsed
                  ? "Write a message"
                  : "Collapse input"}
            </button>
            {composerCollapsed && running && (
              <button
                type="button"
                onClick={() => {
                  if (stream.runId)
                    void window.modera.runs
                      .cancel(stream.runId)
                      .catch((cause) => setError(String(cause)));
                }}
              >
                {i18n.language.startsWith("zh") ? "停止" : "Stop"}
              </button>
            )}
          </div>
        )}
        <PluginComposerSlot
          selection={selection}
          disabled={running || pending}
        />
        <ChatComposer
          key={`${conversation?.id ?? "draft"}:${draftGeneration}`}
          attachments={attachments}
          onAttachments={setAttachments}
          onAttachmentError={setError}
          pause={stream.pause ?? "running"}
          onPause={() => {
            if (!stream.runId) return;
            const operation =
              !stream.pause || stream.pause === "running"
                ? window.modera.runs.pause
                : window.modera.runs.resume;
            void operation(stream.runId).catch((cause: unknown) =>
              setError(String(cause)),
            );
          }}
          input={input}
          context={stream.metrics?.context ?? cumulative?.context}
          compacting={running && stream.compaction === "running"}
          onInput={setInput}
          selection={selection}
          onSelection={onSelection}
          profiles={profiles}
          running={running}
          pending={pending}
          onSettings={onOpenSettings}
          onSend={() => void send()}
          onCancel={() => {
            if (stream.runId)
              void window.modera.runs
                .cancel(stream.runId)
                .catch((cause: unknown) => setError(String(cause)));
          }}
        />
      </ChatComposerDock>
    </section>
  );
}
