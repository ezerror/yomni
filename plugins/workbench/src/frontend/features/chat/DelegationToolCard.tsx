import type { ConversationWorkflowSnapshot as Conversation } from "@anypal/contracts/conversation-workflow";
import { useCallback, useEffect, useState } from "react";
import { AgentTaskButton } from "@anypal/ui/agent-identity";
import type { SessionId, ToolCall } from "@anypal/contracts";
import { conversationApi } from "../../app/conversation-api";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";
import { useToolLabel } from "../plugin-ui/useToolLabel";
import { emptyStream, useRunStreams } from "./useRunStreams";
import { useTranslation } from "react-i18next";

/** A tool payload is only a hint; the host-owned child record proves this relationship. */
export function DelegationToolCard({
  call,
  childId,
  fallback,
}: {
  call: ToolCall;
  childId: string;
  open: boolean;
  onToggle: (open: boolean) => void;
  fallback: React.ReactNode;
}) {
  const { sessionId, openConversation } = usePluginUi();
  const { t, i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const toolLabel = useToolLabel();
  const [child, setChild] = useState<Conversation | null>(null);
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    const value = await conversationApi.get(childId as SessionId);
    if (
      !value ||
      value.deletedAt ||
      value.delegationSource?.parentSessionId !== sessionId ||
      value.delegationSource.parentToolCallId !== call.id
    ) {
      setChild(null);
      return;
    }
    setChild(value);
  }, [childId, sessionId, call.id]);
  useEffect(() => {
    void refresh().catch(() => setError(t("conversation.childUnavailable")));
  }, [refresh, t]);
  const streams = useRunStreams(refresh, childId);
  const stream = streams[childId] ?? emptyStream;
  if (!child) return <>{fallback}</>;
  const status =
    stream.outcome ??
    (stream.runId ? "running" : (child.run?.status ?? "interrupted"));
  const active = ["running", "starting", "paused", "pause-requested"].includes(
    status,
  );
  const pending = stream.toolCalls
    .filter((tool) => !stream.toolResults.has(tool.id))
    .at(-1);
  const task =
    child.messages.find((message) => message.role === "user")?.content ?? "";
  const preview = pending
    ? `${zh ? "正在使用" : "Using"} ${toolLabel(pending.name, pending.title ?? pending.name)}`
    : stream.content ||
      stream.thinking ||
      child.run?.content ||
      child.messages.filter((m) => m.role === "assistant").at(-1)?.content ||
      task;
  return (
    <div className="delegation-task-entry">
      <AgentTaskButton
        name={child.delegationSource!.agentName}
        icon={child.delegationSource!.agentIcon ?? "bot"}
        status={t(`conversation.delegateStatus.${status}`)}
        active={active}
        preview={preview}
        label={`${zh ? "查看子智能体" : "View subagent"} ${child.delegationSource!.agentName}`}
        onClick={() => {
          void openConversation(child.id)
            .then((opened) => {
              if (!opened) setError(t("conversation.childUnavailable"));
            })
            .catch(() => setError(t("conversation.childUnavailable")));
        }}
      />
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
