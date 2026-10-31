import { lazy, Suspense, type ComponentProps } from "react";

const Messages = lazy(() =>
  import("./ConversationMessages").then((module) => ({
    default: module.ConversationMessages,
  })),
);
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
  if (!props.messages.length && !props.live) return null;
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
