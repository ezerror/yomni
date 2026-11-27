import {
  AgentActivity,
  type AgentActivityProps,
  type AgentActivityItem,
} from "@yomni/ui/agent-activity";
import type { ChatMessage, ToolDefinition } from "@yomni/contracts";
import type { ProcessItem } from "./processProjection";
import { usePluginUi } from "@yomni/ui-runtime";
import { useEffect, useState } from "react";
import type { ConversationFindMatch } from "./conversation-find-documents";

export function ProcessActivity({
  items,
  renderItems,
  results,
  running,
  definitions,
  children,
  findMatch,
  ...props
}: Omit<AgentActivityProps, "items"> & {
  items: readonly ProcessItem[];
  renderItems: (items: readonly ProcessItem[]) => AgentActivityItem[];
  results: ReadonlyMap<string, ChatMessage>;
  running: boolean;
  definitions?: readonly ToolDefinition[] | undefined;
  findMatch?: ConversationFindMatch | undefined;
}) {
  const { tools } = usePluginUi();
  const [revealed, setRevealed] = useState<boolean>();
  useEffect(() => {
    if (findMatch) setRevealed(true);
  }, [findMatch]);
  const awaitingInput =
    running &&
    items.some(
      (item) =>
        item.kind === "tools" &&
        item.calls.some(
          (call) =>
            !results.has(call.id) &&
            (definitions ?? tools).some(
              (tool) =>
                tool.id === call.name.replace(/-/g, "_") &&
                tool.executionKind === "interaction",
            ),
        ),
    );
  const interactionProps: Partial<AgentActivityProps> = awaitingInput
    ? { defaultOpen: true, collapseOnComplete: false }
    : {};
  return (
    <AgentActivity
      key={awaitingInput ? "awaiting-input" : "activity"}
      {...props}
      {...interactionProps}
      {...(revealed === undefined ? {} : { open: revealed, onOpenChange: setRevealed })}
      items={renderItems(items)}
    >
      {children}
    </AgentActivity>
  );
}
