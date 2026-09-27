import { memo, useMemo, useState } from "react";
import { ChevronRight, LoaderCircle, Workflow, CheckCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ChatMessage, ToolDefinition } from "@modera/contracts";
import { MessageView, type MessageBookmarks } from "./MessageView";
import type { MessageDeletionContext } from "./DeleteMessageTurn";
import { ProcessToolGroup } from "./ProcessToolGroup";
import { projectProcess } from "./processProjection";
import { indexToolResults } from "./toolPresentation";
import "./process-timeline.css";
export function groupTurns(messages: readonly ChatMessage[]) {
  const turns: { id: string; user?: ChatMessage; steps: ChatMessage[] }[] = [];
  for (const message of messages) {
    if (message.role === "user" || !turns.length)
      turns.push({
        id: message.id,
        ...(message.role === "user" ? { user: message } : {}),
        steps: [],
      });
    if (message.role !== "user") turns[turns.length - 1]!.steps.push(message);
  }
  return turns;
}
export const ConversationMessages = memo(function ConversationMessages({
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
}: {
  bookmarks?: MessageBookmarks | undefined;
  deletion?: MessageDeletionContext | undefined;
  onQuote?: ((message: ChatMessage, mode?: "quote" | "restore" | "branch" | "edit" | "regenerate") => void | Promise<void>) | undefined;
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
  onQuote?: ((message: ChatMessage, mode?: "quote" | "restore" | "branch" | "edit" | "regenerate") => void | Promise<void>) | undefined;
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
  const zh = i18n.language.startsWith("zh");
  const [manual, setManual] = useState<boolean | null>(null);
  const liveProcess = live && live.phase !== "final_answer" ? live : undefined;
  const { items, final, last } = useMemo(
    () =>
      projectProcess(liveProcess ? [...steps, liveProcess] : steps, running),
    [steps, live, running],
  );
  const results = useMemo(
    () => new Map([...indexToolResults(steps), ...(liveResults ?? [])]),
    [steps, liveResults],
  );
  const metrics = live?.metrics ?? runMetrics ?? last?.metrics;
  const stopped = !running && (stoppedByHost || last?.outcome === "cancelled");
  const open =
    manual ??
    (stopped && !final?.content
      ? true
      : running);
  const seconds = Math.max(0, Math.floor((metrics?.durationMs ?? 0) / 1000));
  const elapsed = zh
    ? (seconds < 60 ? `用时 ${seconds}秒` : `用时 ${Math.floor(seconds / 60)}分钟${seconds % 60}秒`)
    : (seconds < 60 ? `Worked for ${seconds}s` : `Worked for ${Math.floor(seconds / 60)}m ${seconds % 60}s`);
  return (
    <>
      {(items.length > 0 || running || stopped) && (
        <div className={`process-timeline ${running ? "running" : "done"}`}>
          <button
            className="process-toggle"
            aria-expanded={open}
            onClick={() => setManual(!open)}
          >
            {running ? (
              <LoaderCircle size={14} className="tool-spinner" />
            ) : (
              <Workflow size={14} />
            )}
            <span>{elapsed}</span>
            {compaction === "running" && <small>{zh ? "正在压缩上下文" : "Compacting context"}</small>}
            <ChevronRight size={12} className={open ? "expanded" : ""} />
          </button>

          {open && (
            <div className="process-steps">
              {items.map((item) => (
                <div className="process-step" key={item.id}>
                  {item.kind === "message" ? (
                    <MessageView
                      onQuote={onQuote}
                      message={item.message}
                      live={
                        item.message.id === live?.id &&
                        running &&
                        !live?.toolCalls?.length &&
                        (!item.message.thinking || !live?.content)
                      }
                      intermediate
                    />
                  ) : (
                    <ProcessToolGroup
                      item={item}
                      results={results}
                      running={running}
                      zh={zh}
                      definitions={definitions}
                    />
                  )}
                </div>
              ))}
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
            </div>
          )}
          {stopped && !final?.content && (
            <p className="process-stopped" role="status">
              {zh
                ? "已停止，尚未生成最终回复。执行记录保留在上方。"
                : "Stopped before a final response. Execution details are preserved above."}
            </p>
          )}
        </div>
      )}
      {final?.content && <MessageView message={{ ...final, thinking: "" }} onQuote={onQuote} bookmarks={bookmarks} deletion={deletion} />}
      {live?.content &&
        !live.toolCalls?.length &&
        live.phase === "final_answer" && (
          <MessageView message={{ ...live, thinking: "" }} live={running} />
        )}
    </>
  );
});
