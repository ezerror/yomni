import {
  AgentActivity,
  type AgentActivityProps,
  type AgentActivityItem,
} from "@modera/ui";
import type { ChatMessage, ToolDefinition } from "@modera/contracts";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";
import {
  partitionProcessInteractions,
  type ProcessItem,
} from "./processProjection";
import { ToolTimeline } from "./ToolTimeline";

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
  const { tools, descriptors } = usePluginUi();
  const sections = partitionProcessInteractions(
    items,
    (call) =>
      (definitions ?? tools).some(
        (tool) =>
          tool.id === call.name.replace(/-/g, "_") &&
          tool.executionKind === "interaction",
      ) &&
      descriptors.some(
        (item) =>
          item.slot === "tool.result" &&
          item.hostRenderer &&
          item.toolNames?.includes(call.name),
      ),
  );
  if (!sections.length)
    return (
      <AgentActivity {...props} items={[]}>
        {children}
      </AgentActivity>
    );
  return (
    <>
      {sections.map((section, index) =>
        section.kind === "interaction" ? (
          <ToolTimeline
            key={section.id}
            standalone
            calls={[section.call]}
            results={results}
            running={running}
            {...(definitions ? { definitions } : {})}
          />
        ) : (
          <AgentActivity
            key={section.id}
            {...props}
            status={index < sections.length - 1 ? "complete" : props.status}
            defaultOpen={
              index === sections.length - 1 &&
              (props.defaultOpen ?? props.status === "running")
            }
            items={renderItems(section.items)}
          >
            {index === sections.length - 1 && children}
          </AgentActivity>
        ),
      )}
      {sections.at(-1)?.kind === "interaction" && children}
    </>
  );
}
