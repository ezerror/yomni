import {
  AgentActivity,
  type AgentActivityProps,
  type AgentActivityItem,
} from "@anypal/ui/agent-activity";
import type { ChatMessage, ToolDefinition } from "@anypal/contracts";
import type { ProcessItem } from "./processProjection";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";

export function ProcessActivity({
  items,
  renderItems,
  results,
  running,
  definitions,
  children,
  ...props
}: Omit<AgentActivityProps, "items"> & {
  items: readonly ProcessItem[];
  renderItems: (items: readonly ProcessItem[]) => AgentActivityItem[];
  results: ReadonlyMap<string, ChatMessage>;
  running: boolean;
  definitions?: readonly ToolDefinition[] | undefined;
}) {
  const { tools } = usePluginUi();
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
      items={renderItems(items)}
    >
      {children}
    </AgentActivity>
  );
}
