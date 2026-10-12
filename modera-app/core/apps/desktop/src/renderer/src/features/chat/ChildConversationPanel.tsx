import { useCallback, useEffect, useState } from "react";
import type { Conversation, SessionId } from "@modera/contracts";
import { conversationApi } from "../../app/conversation-api";
import { runApi } from "../../app/run-api";
import { PluginUiProvider, usePluginUi } from "../plugin-ui/PluginUiProvider";
import { ConversationMessages } from "./ConversationMessages";
import { emptyStream, useRunStreams } from "./useRunStreams";
import { useTranslation } from "react-i18next";
import { Square, LoaderCircle } from "@modera/ui/icons";
import { ToolApprovals } from "./ToolApprovals";
import { Tooltip } from "@modera/ui";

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
  }, [sessionId, t]);
  const streams = useRunStreams(refresh);
  useEffect(() => {
    let alive = true;
    void refresh().catch((cause) => {
      if (alive) setError(String(cause));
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
        role: "assistant" as const,
        content: stream.content,
        thinking: stream.thinking,
        toolCalls: stream.toolCalls,
        createdAt: "",
        ...(stream.metrics ? { metrics: stream.metrics } : {}),
      }
    : undefined;
  if (!conversation) return <p role="status">{error || "…"}</p>;
  return (
    <PluginUiProvider
      projectId={conversation.projectId}
      sessionId={conversation.id}
      openConversation={openConversation}
    >
      <div className="child-conversation-panel" aria-label={conversation.title}>
        <div className="child-panel-status">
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
                  void runApi.cancel(stream.runId!).catch((cause) => {
                    setError(String(cause));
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
                  <Square
                    size={13}
                    fill="currentColor"
                    strokeWidth={0}
                    aria-hidden="true"
                  />
                )}
              </button>
            </Tooltip>
          )}
        </div>
        {error && <p role="alert">{error}</p>}
        <ConversationMessages
          messages={messages}
          live={live}
          running={running}
          liveResults={stream.toolResults}
        />
        <ToolApprovals
          sessionId={conversation.id}
          onPendingChange={pendingChanged}
          onWaitingChange={setWaiting}
        />
      </div>
    </PluginUiProvider>
  );
}
