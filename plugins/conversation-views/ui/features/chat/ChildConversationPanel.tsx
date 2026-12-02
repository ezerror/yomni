import type { ConversationWorkflowSnapshot as Conversation } from "@yomni/contracts/conversation-workflow";
import { useCallback, useEffect, useState } from "react";
import type { SessionId } from "@yomni/contracts";
import { conversationApi } from "../../app/conversation-api";
import { domainProjectId } from "../../app/project-scope";
import { runApi } from "../../app/run-api";
import { PluginUiProvider, usePluginUi } from "@yomni/ui-runtime";
import { ConversationMessages } from "./ConversationMessages";
import { emptyStream, useRunStreams } from "./useRunStreams";
import { useTranslation } from "react-i18next";
import { Square, LoaderCircle } from "@yomni/ui/icons";
import { ToolApprovals } from "./ToolApprovals";
import { AgentIdentity } from "@yomni/ui/agent-identity";
import { Button } from "@yomni/ui/primitives";
import { MessageScroller } from "@yomni/ui/message-scroller";
import { Tooltip } from "@yomni/ui/tooltip";
import { conversationAgentIdentity } from "./agent-identity";

export function ChildConversationPanel({ sessionId }: { sessionId: string }) {
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [error, setError] = useState("");
  const [stopping, setStopping] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const { openConversation } = usePluginUi();
  const { t, i18n } = useTranslation("core");
  const pendingChanged = useCallback(() => {}, []);
  const refresh = useCallback(async () => {
    const value = await conversationApi.get(sessionId as SessionId);
    if (!value?.delegationSource || value.deletedAt)
      throw new Error(t("conversation.childUnavailable"));
    setConversation(value);
    setError("");
  }, [sessionId, t]);
  const streams = useRunStreams(refresh, sessionId);
  useEffect(() => {
    let alive = true;
    void refresh().catch(() => {
      if (alive) setError(t("conversation.childUnavailable"));
    });
    return () => {
      alive = false;
    };
  }, [refresh]);
  const stream = streams[sessionId] ?? emptyStream;
  const running = !!stream.runId && !stream.outcome;
  const messages = [...(conversation?.messages ?? [])];
  const ids = new Set(messages.map((message) => message.id));
  messages.push(
    ...(stream.savedMessages ?? []).filter((message) => !ids.has(message.id)),
  );
  const live = running
    ? {
        id: "stream",
        ...(stream.runId ? { sourceRunId: stream.runId } : {}),
        role: "assistant" as const,
        content: stream.content,
        thinking: stream.thinking,
        ...(stream.messagePhase ? { phase: stream.messagePhase } : {}),
        toolCalls: stream.toolCalls,
        createdAt: "",
        ...(stream.metrics ? { metrics: stream.metrics } : {}),
      }
    : undefined;
  const zh = i18n.language.startsWith("zh");
  if (!conversation)
    return (
      <div className="child-panel-empty" role="status">
        {error}
        {error && (
          <Button
            size="small"
            variant="quiet"
            onClick={() =>
              void refresh().catch(() =>
                setError(t("conversation.childUnavailable")),
              )
            }
          >
            {zh ? "重试" : "Retry"}
          </Button>
        )}
      </div>
    );
  return (
    <PluginUiProvider
      projectId={conversation.projectId ?? "independent"}
      resolveProjectId={domainProjectId}
      sessionId={conversation.id}
      openConversation={openConversation}
    >
      <div className="child-conversation-panel" aria-label={conversation.title}>
        <div className="child-panel-status">
          <AgentIdentity {...conversationAgentIdentity(conversation, zh)!} />
          <span>
            {waiting
              ? i18n.language.startsWith("zh")
                ? "等待授权"
                : "Waiting for approval"
              : t(
                  `conversation.delegateStatus.${stream.outcome ?? (running ? "running" : (conversation.run?.status ?? "interrupted"))}`,
                )}
          </span>
          {running && stream.runId && (
            <Tooltip content={t("conversation.stopChild")}>
              <button
                className="child-panel-stop"
                type="button"
                aria-label={t("conversation.stopChild")}
                disabled={stopping}
                aria-busy={stopping}
                onClick={() => {
                  setStopping(true);
                  void runApi.cancel(stream.runId!).catch(() => {
                    setError(
                      zh ? "停止失败，请重试" : "Could not stop; try again",
                    );
                    setStopping(false);
                  });
                }}
              >
                {stopping ? (
                  <LoaderCircle
                    size={15}
                    className="tool-spinner"
                    aria-hidden="true"
                  />
                ) : (
                  <Square size={13} fill="currentColor" aria-hidden="true" />
                )}
              </button>
            </Tooltip>
          )}
        </div>
        {error && <p role="alert">{error}</p>}
        <MessageScroller
          label={zh ? "子智能体执行过程" : "Subagent activity"}
          busy={running}
        >
          <ConversationMessages
            sessionId={conversation.id}
            detail
            messages={messages}
            live={live}
            liveActivity={stream.activityMessages}
            running={running}
            liveResults={stream.toolResults}
            runMetrics={stream.metrics ?? conversation.run?.metrics}
            stopped={
              stream.outcome === "cancelled" ||
              conversation.run?.status === "cancelled"
            }
          />
          {running &&
            !stream.content &&
            !stream.thinking &&
            !stream.activityMessages?.length &&
            !stream.toolCalls.length && (
              <p className="waiting" role="status">
                {zh ? "正在等待模型输出…" : "Waiting for model output…"}
              </p>
            )}
          {(stream.error || conversation.run?.error) && (
            <p role="alert">
              {zh
                ? "子任务未完成，已返回的内容仍保留。可在主会话中调整任务后重试。"
                : "The subtask did not finish. Its output is preserved; adjust the task in the main conversation and retry."}
            </p>
          )}
          {stream.toolProgress.size > 0 && (
            <p role="status">{[...stream.toolProgress.values()].at(-1)}</p>
          )}
          <ToolApprovals
            sessionId={conversation.id}
            onPendingChange={pendingChanged}
            onWaitingChange={setWaiting}
          />
        </MessageScroller>
      </div>
    </PluginUiProvider>
  );
}
