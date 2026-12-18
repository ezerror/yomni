import type { ConversationWorkflowSnapshot as Conversation } from "@yomni/contracts/conversation-workflow";
import {
  useCallback,
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
} from "react";
import type {
  ChatMessage,
  PluginUiDescriptor,
  RunInterruption,
} from "@yomni/contracts";
import { useTranslation } from "react-i18next";
import { PluginFrontend } from "@yomni/ui-runtime";
import { ConversationMessages } from "./ConversationMessages";
import type { StreamState } from "./useRunStreams";
import { ToolApprovals } from "./deferred-chat-content";
import { usePendingToolCalls } from "./ToolApprovalScope";
import { stageState } from "./stage-state";
import { EmbeddedStage } from "@yomni/ui-runtime";
import { usePluginUi } from "@yomni/ui-runtime";
import { stagePresentation } from "./stage-presentation";

export function ConversationStage({
  descriptor,
  sessionId,
  messages,
  goal,
  live,
  stream,
  interruption,
  waiting: questionPending,
  error,
  contextId,
  placement,
  composerHeight,
  onPlacement,
  onModal,
}: {
  descriptor: PluginUiDescriptor;
  sessionId: string;
  messages: readonly ChatMessage[];
  goal?: Conversation["goal"];
  live: ChatMessage | undefined;
  stream: StreamState;
  interruption?: RunInterruption | undefined;
  waiting: boolean;
  error: string;
  contextId: string;
  placement: "immersive" | "sidebar";
  composerHeight: number;
  onPlacement: (placement: "immersive" | "sidebar") => void;
  onModal: (open: boolean) => void;
}) {
  const { projectId } = usePluginUi({ observeRevisions: false });
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    document.documentElement.dataset.theme === "dark" ? "dark" : "light",
  );
  const reading = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const transcript = useRef<HTMLDetailsElement>(null);
  const pendingCalls = usePendingToolCalls();
  const waiting = questionPending || !!pendingCalls?.size;
  const revealDecision = useCallback(() => {
    if (!waiting || !transcript.current || !reading.current) return;
    transcript.current.open = true;
    follow.current = true;
    reading.current.scrollTop = reading.current.scrollHeight;
  }, [waiting]);
  useLayoutEffect(revealDecision, [revealDecision]);
  const lastUser = messages
    .filter((message) => message.role === "user" && !message.delegationReport)
    .at(-1)?.id;
  useEffect(() => {
    follow.current = true;
  }, [lastUser]);
  useEffect(() => {
    if (follow.current && reading.current)
      reading.current.scrollTop = reading.current.scrollHeight;
  }, [messages, live?.content, live?.thinking, stream.toolResults]);
  useEffect(() => {
    const update = () =>
      setTheme(
        document.documentElement.dataset.theme === "dark" ? "dark" : "light",
      );
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, []);
  if (descriptor.stage?.embedded)
    return (
      <EmbeddedStage
        id={descriptor.id}
        projectId={projectId}
        onPlacement={onPlacement}
        onModal={onModal}
        presentation={stagePresentation({
          contextId,
          locale: i18n.language,
          placement,
          composerHeight,
          messages,
          live,
          stream,
          waiting,
          error,
          theme,
        })}
      />
    );
  return (
    <div className="conversation-stage">
      <div className="conversation-stage-scene">
        {sessionId ? (
          <PluginFrontend
            panel
            request={{ id: descriptor.id, sessionId, locale: i18n.language }}
            stage={stageState(stream, waiting, error, theme)}
          />
        ) : (
          <p className="waiting">
            {zh
              ? "发送消息后，舞台会随对话一起启动。"
              : "Send a message to open this conversation stage."}
          </p>
        )}
      </div>
      {error && (
        <p role="alert" className="run-error">
          {error}
        </p>
      )}
      <details ref={transcript} className="conversation-stage-transcript" open>
        <summary>{zh ? "对话与工作记录" : "Conversation & activity"}</summary>
        <div
          className="conversation-stage-reading"
          ref={reading}
          onScroll={() => {
            const element = reading.current;
            if (element)
              follow.current =
                element.scrollHeight -
                  element.scrollTop -
                  element.clientHeight <
                60;
          }}
        >
          <ConversationMessages
            sessionId={sessionId}
            messages={messages}
            goal={goal}
            running={!!stream.runId}
            live={live}
            liveActivity={stream.activityMessages}
            liveResults={stream.toolResults}
            interruption={interruption}
            stopped={stream.outcome === "cancelled"}
            failed={stream.outcome === "failed"}
            compaction={stream.compaction}
          />
          <ToolApprovals
            sessionId={sessionId}
            onPendingChange={revealDecision}
          />
        </div>
      </details>
    </div>
  );
}
