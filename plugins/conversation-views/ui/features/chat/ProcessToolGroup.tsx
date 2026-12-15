import { memo, useContext, useEffect, useState } from "react";
import type { ChatMessage, ToolDefinition } from "@yomni/contracts";
import type { ProcessItem } from "./processProjection";
import { ToolTimeline } from "./ToolTimeline";
import type { ConversationFindMatch } from "./conversation-find-documents";
import { ConversationDisclosureContext } from "./conversation-disclosure";
import { AgentToolGroup } from "@yomni/ui/agent-activity";
import { MarkdownImage } from "./MarkdownImage";
import { processToolState } from "./process-tool-state";
import { useLabel } from "@yomni/ui/provider";
import { ImageIcon } from "@yomni/ui/icons";

export const ProcessToolGroup = memo(function ProcessToolGroup(props: ProcessToolGroupProps) {
  const groups = groupActivities(props.item.calls, props.results, props.running);
  return (
    <div className="process-activity-groups">
      {groups.map((calls, index) => (
        <ProcessToolSubgroup
          {...props}
          key={calls[0]!.id}
          item={{ ...props.item, id: index === 0 ? props.item.id : `${props.item.id}:${calls[0]!.id}`, calls }}
          currentActivity={props.currentActivity && index === groups.length - 1 &&
            calls.some((call) => call.cliActivity?.kind !== "image-view")}
          revealTool={calls.some((call) => call.id === props.revealTool?.toolCallId) ? props.revealTool : undefined}
        />
      ))}
    </div>
  );
});

type ProcessToolGroupProps = {
  sessionId?: string | undefined;
  initiallyExpanded: boolean;
  item: Extract<ProcessItem, { kind: "tools" }>;
  results: ReadonlyMap<string, ChatMessage>;
  running: boolean;
  currentActivity?: boolean | undefined;
  zh: boolean;
  definitions?: readonly ToolDefinition[] | undefined;
  reasoning?: React.ReactNode;
  revealThought?: ConversationFindMatch | undefined;
  revealTool?: Pick<ConversationFindMatch, "toolCallId" | "fileIndex" | "diffPage"> | undefined;
};

function groupActivities(calls: ProcessToolGroupProps["item"]["calls"], results: ProcessToolGroupProps["results"], running: boolean) {
  const groups: (typeof calls)[] = [];
  let inImages = false;
  for (const call of calls) {
    const state = processToolState(call, results.get(call.id), running);
    const kind = state === "done" || (state === "running" && call.cliActivity?.kind === "progress")
      ? call.cliActivity?.kind : undefined;
    let group = groups.at(-1);
    if (!group || kind === "progress" || (kind === "image-view") !== inImages) {
      group = [];
      groups.push(group);
      inImages = kind === "image-view";
    }
    group.push(call);
  }
  return groups;
}

function ProcessToolSubgroup({
  sessionId,
  initiallyExpanded,
  item,
  results,
  running,
  currentActivity,
  definitions,
  revealTool,
  reasoning,
  revealThought,
}: ProcessToolGroupProps) {
  const label = useLabel();
  const choices = useContext(ConversationDisclosureContext);
  const [open, setOpen] = useState(() => choices?.get("group", item.id));
  useEffect(() => {
    if (revealTool || revealThought) setOpen(true);
  }, [revealTool, revealThought]);
  const changeOpen = (value: boolean) => {
    choices?.set("group", item.id, value);
    setOpen(value);
  };
  if (item.calls.every((call) => call.cliActivity?.kind === "image-view" &&
      processToolState(call, results.get(call.id), running) === "done")) {
    const imagesOpen = open ?? true;
    const images = item.calls.flatMap((call) => call.cliActivity?.kind === "image-view"
      ? call.cliActivity.paths.map((path) => ({ call: call.id, path })) : []);
    return (
      <AgentToolGroup
        summary={label(`已查看 ${images.length} 张图片`, `Viewed ${images.length} ${images.length === 1 ? "image" : "images"}`)}
        icon={<ImageIcon size={14} aria-hidden="true" />}
        open={imagesOpen}
        onOpenChange={changeOpen}
      >
        <div className="process-viewed-images">
          {imagesOpen && images.map(({ call, path }, index) => (
            <div key={`${call}:${index}`} data-tool-call-id={call}>
              <MarkdownImage src={path} alt={path.split(/[\\/]/).at(-1) ?? path} />
            </div>
          ))}
        </div>
      </AgentToolGroup>
    );
  }
  return (
    <ToolTimeline
      sessionId={sessionId}
      reasoning={reasoning}
      calls={item.calls}
      results={results}
      running={running}
      currentActivity={currentActivity ?? false}
      groupOpen={open ?? (initiallyExpanded ? true : undefined)}
      onGroupOpenChange={changeOpen}
      autoFollow={false}
      revealTool={revealTool}
      {...(definitions ? { definitions } : {})}
    />
  );
}
