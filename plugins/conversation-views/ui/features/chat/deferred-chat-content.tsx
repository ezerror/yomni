import { lazy, Suspense, use, type ComponentProps } from "react";

let preparedMessages: typeof import("./ConversationMessages").ConversationMessages | undefined;
let messagesRequest: Promise<void> | undefined;

export function prepareConversationMessages(): Promise<void> {
  return (messagesRequest ??= import("./ConversationMessages").then((module) => {
    preparedMessages = module.ConversationMessages;
  }));
}

function Messages(
  props: ComponentProps<typeof import("./ConversationMessages").ConversationMessages>,
) {
  const PreparedMessages = preparedMessages;
  if (!PreparedMessages) use(prepareConversationMessages());
  const Transcript = preparedMessages!;
  return <Transcript {...props} />;
}
const Stage = lazy(() =>
  import("./ConversationStage").then((module) => ({
    default: module.ConversationStage,
  })),
);
const Timeline = lazy(() =>
  import("./ToolTimeline").then((module) => ({ default: module.ToolTimeline })),
);
const Approvals = lazy(() =>
  import("./ToolApprovals").then((module) => ({
    default: module.ToolApprovals,
  })),
);

export function ConversationMessages(props: ComponentProps<typeof Messages>) {
  if (!props.messages.length && !props.live && !props.running) return null;
  return (
    <Suspense fallback={null}>
      <Messages {...props} />
    </Suspense>
  );
}
export function ConversationStage(props: ComponentProps<typeof Stage>) {
  return (
    <Suspense fallback={null}>
      <Stage {...props} />
    </Suspense>
  );
}
export function ToolTimeline(props: ComponentProps<typeof Timeline>) {
  if (!props.calls.length) return null;
  return (
    <Suspense fallback={null}>
      <Timeline {...props} />
    </Suspense>
  );
}
export function ToolApprovals(props: ComponentProps<typeof Approvals>) {
  if (!props.sessionId) return null;
  return (
    <Suspense fallback={null}>
      <Approvals {...props} />
    </Suspense>
  );
}
