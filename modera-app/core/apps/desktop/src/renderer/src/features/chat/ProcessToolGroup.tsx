import { AgentDisclosure } from "@modera/ui";
import { memo, useState } from "react";
import { ChevronRight, LoaderCircle, Layers } from "lucide-react";
import type { ChatMessage, ToolDefinition } from "@modera/contracts";
import type { ProcessItem } from "./processProjection";
import { ToolTimeline } from "./ToolTimeline";
import { MessageView } from "./MessageView";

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
  const [manual, setManual] = useState<boolean | null>(null);
  const pending = running && item.calls.some((c) => !results.has(c.id));
  const open = manual ?? pending;
  return (
    <div className="process-tool-group">
      <button
        className="process-group-toggle"
        aria-expanded={open}
        onClick={() => setManual(!open)}
      >
        {pending ? (
          <LoaderCircle size={14} className="tool-spinner" />
        ) : (
          <Layers size={14} />
        )}
        <span>{zh ? "执行了工具" : "Used tools"}</span>
        <small>{item.calls.length}</small>
        <ChevronRight size={12} className={open ? "expanded" : ""} />
      </button>
      <AgentDisclosure open={open}><div className="process-group-body">
          <ToolTimeline
            calls={item.calls}
            results={results}
            running={pending}
            {...(definitions ? { definitions } : {})}
          />
        </div></AgentDisclosure>
      {item.thoughts.map((message) => (
        <MessageView key={message.id} message={message} intermediate />
      ))}
    </div>
  );
});
