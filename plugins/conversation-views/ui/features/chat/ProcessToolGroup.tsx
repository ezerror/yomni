import { memo, useEffect, useState } from "react";
import type { ChatMessage, ToolDefinition } from "@yomni/contracts";
import type { ProcessItem } from "./processProjection";
import { ToolTimeline } from "./ToolTimeline";
import type { ConversationFindMatch } from "./conversation-find-documents";

export const ProcessToolGroup = memo(function ProcessToolGroup({
  item,
  results,
  running,
  zh,
  definitions,
  revealTool,
}: {
  item: Extract<ProcessItem, { kind: "tools" }>;
  results: ReadonlyMap<string, ChatMessage>;
  running: boolean;
  zh: boolean;
  definitions?: readonly ToolDefinition[] | undefined;
  revealTool?: Pick<ConversationFindMatch, "toolCallId"> | undefined;
}) {
  const [open, setOpen] = useState(true);
  useEffect(() => {
    if (revealTool) setOpen(true);
  }, [revealTool]);
  return (
    <ToolTimeline
      calls={item.calls}
      results={results}
      running={running}
      groupOpen={open}
      onGroupOpenChange={setOpen}
      autoFollow={false}
      revealTool={revealTool}
      {...(definitions ? { definitions } : {})}
    />
  );
});
