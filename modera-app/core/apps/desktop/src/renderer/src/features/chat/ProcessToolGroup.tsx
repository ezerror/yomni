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
  autoOpen,
  autoFollow = true,
}: {
  item: Extract<ProcessItem, { kind: "tools" }>;
  results: ReadonlyMap<string, ChatMessage>;
  running: boolean;
  zh: boolean;
  definitions?: readonly ToolDefinition[] | undefined;
  autoOpen?: boolean;
  autoFollow?: boolean;
}) {
  const [manual, setManual] = useState<boolean | null>(null);
  const pending = running && item.calls.some((c) => !results.has(c.id));
  const open = manual ?? autoOpen ?? pending;
  return <ToolTimeline calls={item.calls} results={results} running={running}
    groupOpen={open} onGroupOpenChange={setManual}
    autoFollow={autoFollow && (autoOpen ?? pending)}
    {...(definitions ? { definitions } : {})} />;
});
