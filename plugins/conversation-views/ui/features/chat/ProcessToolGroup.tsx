import { memo, useContext, useEffect, useState } from "react";
import type { ChatMessage, ToolDefinition } from "@yomni/contracts";
import type { ProcessItem } from "./processProjection";
import { ToolTimeline } from "./ToolTimeline";
import type { ConversationFindMatch } from "./conversation-find-documents";
import { ConversationDisclosureContext } from "./conversation-disclosure";

export const ProcessToolGroup = memo(function ProcessToolGroup({
  sessionId,
  compact = false,
  item,
  results,
  running,
  zh,
  definitions,
  revealTool,
}: {
  sessionId?: string | undefined;
  compact?: boolean;
  item: Extract<ProcessItem, { kind: "tools" }>;
  results: ReadonlyMap<string, ChatMessage>;
  running: boolean;
  zh: boolean;
  definitions?: readonly ToolDefinition[] | undefined;
  revealTool?: Pick<ConversationFindMatch, "toolCallId" | "fileIndex" | "diffPage"> | undefined;
}) {
  const choices = useContext(ConversationDisclosureContext);
  const [open, setOpen] = useState(() => choices?.get("group", item.id));
  useEffect(() => {
    if (revealTool) setOpen(true);
  }, [revealTool]);
  return (
    <ToolTimeline
      sessionId={sessionId}
      compact={compact}
      calls={item.calls}
      results={results}
      running={running}
      {...(!compact ? { recentCallLimit: 3 } : {})}
      groupOpen={open ?? !compact}
      onGroupOpenChange={(value) => {
        choices?.set("group", item.id, value);
        setOpen(value);
      }}
      autoFollow={false}
      revealTool={revealTool}
      {...(definitions ? { definitions } : {})}
    />
  );
});
