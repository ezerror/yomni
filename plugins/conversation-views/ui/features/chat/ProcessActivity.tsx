import {
  AgentActivity,
  type AgentActivityProps,
  type AgentActivityItem,
} from "@yomni/ui/agent-activity";
import type { ChatMessage, ToolDefinition } from "@yomni/contracts";
import type { ProcessItem } from "./processProjection";
import { usePluginUi } from "@yomni/ui-runtime";
import { useContext, useEffect, useMemo, useState } from "react";
import type { ConversationFindMatch } from "./conversation-find-documents";
import { failedToolIds } from "./process-tool-state";
import { revealConversationTool } from "./conversation-source-target";
import { ConversationDisclosureContext } from "./conversation-disclosure";

export function ProcessActivity({
  items,
  renderItems,
  results,
  running,
  definitions,
  children,
  findMatch,
  turnId,
  ...props
}: Omit<AgentActivityProps, "items" | "failedToolCount" | "onInspectFailedTools"> & {
  items: readonly ProcessItem[];
  renderItems: (
    items: readonly ProcessItem[],
    revealTool?: { toolCallId: string },
  ) => AgentActivityItem[];
  results: ReadonlyMap<string, ChatMessage>;
  running: boolean;
  definitions?: readonly ToolDefinition[] | undefined;
  findMatch?: ConversationFindMatch | undefined;
  turnId?: string | undefined;
}) {
  const { tools } = usePluginUi();
  const choices = useContext(ConversationDisclosureContext);
  const savedOpen = turnId ? choices?.get("turn", turnId) : undefined;
  const [revealed, setRevealed] = useState<boolean>();
  const [inspection, setInspection] = useState<{
    toolCallId: string;
    viewport: HTMLElement;
  }>();
  useEffect(() => {
    if (findMatch) {
      setRevealed(true);
      setInspection(undefined);
    }
  }, [findMatch]);
  useEffect(() => {
    if (inspection)
      return revealConversationTool(inspection.viewport, inspection.toolCallId);
  }, [inspection]);
  const failures = useMemo(
    () => failedToolIds(
      items.flatMap((item) => item.kind === "tools" ? item.calls : []),
      results,
    ),
    [items, results],
  );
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
  const open = awaitingInput && choices && turnId ? true : revealed ?? savedOpen;
  function inspectFirstFailure(anchor: HTMLButtonElement) {
    const toolCallId = failures[0];
    const viewport = anchor.closest<HTMLElement>(
      ".yomni-message-scroller-viewport, .conversation-stage-reading",
    ) ?? anchor.closest<HTMLElement>(".process-turn");
    if (toolCallId && viewport) {
      setRevealed(true);
      setInspection({ toolCallId, viewport });
    }
  }
  return (
    <AgentActivity
      key={awaitingInput ? "awaiting-input" : "activity"}
      {...props}
      {...interactionProps}
      {...(open === undefined ? {} : { open })}
      {...(choices && turnId
        ? {
            onUserOpenChange: (open: boolean) => {
              choices.set("turn", turnId, open);
              setRevealed(open);
            },
          }
        : (revealed === undefined ? {} : { onOpenChange: setRevealed }))}
      failedToolCount={failures.length}
      onInspectFailedTools={inspectFirstFailure}
      items={renderItems(items, inspection)}
    >
      {children}
    </AgentActivity>
  );
}
