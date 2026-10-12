import { useCallback, useEffect, useState } from "react";
import {
  Bot,
  CheckCircle2,
  LoaderCircle,
  AlertCircle,
  ArrowRight,
  Clock3,
} from "@modera/ui/icons";
import { ToolExecution } from "@modera/ui";
import type { Conversation, SessionId, ToolCall } from "@modera/contracts";
import { conversationApi } from "../../app/conversation-api";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";
import { emptyStream, useRunStreams } from "./useRunStreams";
import { useToolApprovals } from "./useToolApprovals";
import { toolResult } from "./toolPresentation";
import { useTranslation } from "react-i18next";

/** The child transcript is authoritative; the tool result only supplies a lookup ID. */
export function DelegationToolCard({
  call,
  childId,
  open,
  onToggle,
  fallback,
}: {
  call: ToolCall;
  childId: string;
  open: boolean;
  onToggle: (open: boolean) => void;
  fallback: React.ReactNode;
}) {
  const { sessionId, tools, openConversation } = usePluginUi();
  const { t, i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const [child, setChild] = useState<Conversation | null>(null);
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    const value = await conversationApi.get(childId as SessionId);
    if (
      !value ||
      value.deletedAt ||
      value.delegationSource?.parentSessionId !== sessionId ||
      value.delegationSource.parentToolCallId !== call.id
    )
      return;
    setChild(value);
  }, [childId, sessionId, call.id]);
  useEffect(() => {
    void refresh().catch((cause) => setError(String(cause)));
  }, [refresh]);
  const streams = useRunStreams(refresh);
  const stream = streams[childId] ?? emptyStream;
  const approvals = useToolApprovals();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  if (!child) return <>{fallback}</>;
  const status =
    stream.outcome ??
    (stream.runId ? "running" : (child.run?.status ?? "interrupted"));
  const running =
    status === "running" ||
    status === "starting" ||
    status === "pause-requested" ||
    status === "paused";
  const state = running
    ? "running"
    : status === "completed"
      ? "done"
      : status === "failed"
        ? "failed"
        : "interrupted";
  const messages = [...child.messages];
  const ids = new Set(messages.map((message) => message.id));
  messages.push(
    ...(stream.savedMessages ?? []).filter((message) => !ids.has(message.id)),
  );
  const calls = new Map<string, ToolCall>();
  const results = new Map(
    messages
      .filter((message) => message.role === "tool" && message.toolCallId)
      .map((message) => [message.toolCallId!, message]),
  );
  for (const message of messages)
    for (const tool of message.toolCalls ?? []) calls.set(tool.id, tool);
  for (const tool of stream.toolCalls) calls.set(tool.id, tool);
  for (const [id, result] of stream.toolResults) results.set(id, result);
  const done = [...calls.keys()].filter((id) => results.has(id)).length;
  const task =
    child.messages.find((message) => message.role === "user")?.content ?? "";
  const name = child.delegationSource!.agentName.replace(
    /^(探索|审查|执行) Agent$/u,
    zh ? "$1智能体" : "$1 Agent",
  );
  const pendingApprovals = approvals.requests.filter(
    (request) => request.sessionId === child.id,
  );
  const waitingApproval = running && pendingApprovals.length > 0;
  const parentWaiting = running && streams[sessionId]?.awaitingChildren;
  const metrics = stream.metrics ?? child.run?.metrics;
  const elapsed = running
    ? Math.max(
        0,
        now -
          (stream.startedAt ||
            Date.parse(child.run?.startedAt ?? child.updatedAt)),
      )
    : (metrics?.durationMs ??
      (child.run
        ? Date.parse(child.run.updatedAt) - Date.parse(child.run.startedAt)
        : 0));
  const summary =
    child.run?.content ||
    (status === "completed"
      ? messages.filter((message) => message.role === "assistant").at(-1)
          ?.content
      : "") ||
    child.run?.error ||
    stream.error;
  return (
    <ToolExecution
      name={call.name}
      title={
        running
          ? `${waitingApproval ? (zh ? "子智能体等待授权" : "Subagent awaiting approval") : zh ? "子智能体" : "Subagent"} · ${done}/${calls.size} ${zh ? "个工具" : "tools"}`
          : zh
            ? "子智能体"
            : "Subagent"
      }
      target={task.split("\n")[0]?.slice(0, 100) ?? name}
      metric={`${name} · ${done}/${calls.size} ${zh ? "个工具" : "tools"}`}
      state={state}
      icon={<Bot size={15} />}
      tone="slate"
      locale={zh ? "zh" : "en"}
      open={open}
      onOpenChange={onToggle}
      className="delegation-tool-card"
    >
      <div className="delegation-card-body">
        <div className="delegation-identity">
          <Bot size={15} />
          <strong>{name}</strong>
          <code>{child.delegationSource!.agentId}</code>
          <span>
            {waitingApproval
              ? zh
                ? "等待授权"
                : "Waiting for approval"
              : t(`conversation.delegateStatus.${status}`)}
          </span>
          <small>
            {Math.max(0, Math.round(elapsed / 1000))} s
            {metrics
              ? ` · ${metrics.usage.inputTokens + metrics.usage.outputTokens} tokens`
              : ""}
          </small>
        </div>
        {parentWaiting && (
          <p role="status">
            {zh
              ? "主智能体正在等待子智能体结果"
              : "Parent is waiting for subagent results"}
          </p>
        )}
        {waitingApproval && (
          <p role="status">
            {zh
              ? "打开子智能体会话，在授权提示中允许或拒绝工具调用"
              : "Open the subagent conversation to allow or deny the pending tool request"}
          </p>
        )}
        <div className="delegation-section">
          <span>{zh ? "提示词" : "Task prompt"}</span>
          <pre>{task}</pre>
        </div>
        <div className="delegation-section">
          <span>{zh ? "工具活动" : "Tool activity"}</span>
          <div className="delegation-tools" role="list">
            {[...calls.values()].map((tool) => {
              const result = results.get(tool.id);
              const failed = result && toolResult(result).failed;
              const approval = pendingApprovals.some(
                (request) => request.call.id === tool.id,
              );
              const definition = tools.find((item) => item.id === tool.name);
              const label =
                definition?.locales?.[i18n.language]?.title ??
                definition?.title ??
                tool.title ??
                tool.name;
              return (
                <div
                  className="delegation-tool-row"
                  role="listitem"
                  key={tool.id}
                >
                  {result ? (
                    failed ? (
                      <AlertCircle size={14} />
                    ) : (
                      <CheckCircle2 size={14} />
                    )
                  ) : approval ? (
                    <Clock3 size={14} />
                  ) : running ? (
                    <LoaderCircle size={14} className="tool-spinner" />
                  ) : (
                    <AlertCircle size={14} />
                  )}
                  <strong>{label}</strong>
                  <small
                    data-status={
                      result
                        ? failed
                          ? "failed"
                          : "completed"
                        : approval
                          ? "waiting"
                          : running
                            ? "running"
                            : "interrupted"
                    }
                  >
                    {result
                      ? failed
                        ? zh
                          ? "失败"
                          : "Failed"
                        : zh
                          ? "已完成"
                          : "Completed"
                      : approval
                        ? zh
                          ? "等待授权"
                          : "Waiting for approval"
                        : running
                          ? zh
                            ? "执行中"
                            : "Running"
                          : zh
                            ? "已中断"
                            : "Interrupted"}
                  </small>
                  {failed && (
                    <span className="delegation-tool-error" role="alert">
                      {toolResult(result).preview.slice(0, 2000)}
                    </span>
                  )}
                </div>
              );
            })}
            {!calls.size && (
              <p>
                {running
                  ? zh
                    ? "正在思考，等待工具活动…"
                    : "Thinking, waiting for tool activity…"
                  : zh
                    ? "本次未调用工具"
                    : "No tools were called"}
              </p>
            )}
          </div>
        </div>
        {summary && (
          <div className="delegation-section">
            <span>{zh ? "摘要" : "Summary"}</span>
            <pre>{summary}</pre>
          </div>
        )}
        <button
          className="delegation-open"
          type="button"
          onClick={() =>
            void openConversation(child.id)
              .then((opened) => {
                if (!opened) setError(t("conversation.childUnavailable"));
              })
              .catch((cause) => setError(String(cause)))
          }
        >
          <ArrowRight size={15} />
          {t("conversation.openChild")}
        </button>
        {error && <p role="alert">{error}</p>}
      </div>
    </ToolExecution>
  );
}
