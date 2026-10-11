import { memo, useState } from "react";
import type { ChatMessage, ToolDefinition } from "@modera/contracts";
import type { ProcessItem } from "./processProjection";
import { ToolTimeline } from "./ToolTimeline";

export const ProcessToolGroup = memo(function ProcessToolGroup({
  item,
  results,
  running,
  zh,
  definitions,
}: {
  item: Extract<ProcessItem, { kind: "tools" }>;
  results: ReadonlyMap<string, ChatMessage>;
  running: boolean;
  zh: boolean;
  definitions?: readonly ToolDefinition[] | undefined;
}) {
  const [open, setOpen] = useState(true);
  return (
    <ToolTimeline
      calls={item.calls}
      results={results}
      running={running}
      groupOpen={open}
      onGroupOpenChange={setOpen}
      autoFollow={false}
      {...(definitions ? { definitions } : {})}
    />
  );
});
