import {
  AgentActivity,
  type AgentActivityProps,
  type AgentActivityItem,
} from "@yomni/ui/agent-activity";
import { localizeMetadata, type ChatMessage, type ToolDefinition } from "@yomni/contracts";
import type { ProcessItem } from "./processProjection";
import { useLabel } from "@yomni/ui/provider";
import { usePluginUi } from "@yomni/ui-runtime";
import { Button } from "@yomni/ui/primitives";
import { useContext, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ConversationFindMatch } from "./conversation-find-documents";
import { failedToolIds } from "./process-tool-state";
import { ConversationDisclosureContext } from "./conversation-disclosure";
import { cliMcpLabel, cliToolPresentation } from "./cliToolPresentation";
import { compactCommandPreview, isNativeCommandTool } from "./commandDisplay";
import { usePendingToolCalls } from "./ToolApprovalScope";

export function ProcessActivity({
  compact,
  items,
  renderItems,
  results,
  running,
  definitions,
  children,
  findMatch,
  turnId,
  elapsed,
  finalStarted = false,
  ...props
}: Omit<AgentActivityProps, "items" | "failedToolCount" | "onInspectFailedTools"> & {
  compact?: boolean;
  items: readonly ProcessItem[];
  renderItems: (items: readonly ProcessItem[], failuresOnly: boolean) => AgentActivityItem[];
  elapsed?: string | undefined;
  results: ReadonlyMap<string, ChatMessage>;
  running: boolean;
  definitions?: readonly ToolDefinition[] | undefined;
  findMatch?: ConversationFindMatch | undefined;
  turnId?: string | undefined;
  finalStarted?: boolean;
}) {
  const { tools } = usePluginUi({ select: "tools" });
  const { t, i18n } = useTranslation("core");
  const label = useLabel();
  const pendingApproval = usePendingToolCalls();
  const choices = useContext(ConversationDisclosureContext);
  const savedOpen = turnId ? choices?.get("turn", turnId) : undefined;
  const [revealed, setRevealed] = useState<boolean>();
  const [filterFailures, setFilterFailures] = useState(false);
  useEffect(() => {
    if (findMatch) {
      setRevealed(true);
      setFilterFailures(false);
    }
  }, [findMatch]);
  const calls = useMemo(
    () => items.flatMap((item) => item.kind === "tools" ? item.calls : []),
    [items],
  );
  const entries = useMemo(() => {
    const byName = new Map((definitions ?? tools).map(tool => [tool.id, tool]));
    return calls.map(call => ({
      call,
      definition: byName.get(call.name.replace(/-/g, "_")),
      cli: cliToolPresentation(call.name, i18n.language.startsWith("zh"), call.cliActivity),
    }));
  }, [calls, definitions, tools, i18n.language]);
  const failedCalls = useMemo(() => {
    const failures = new Set(failedToolIds(calls, results));
    return calls.filter(call => failures.has(call.id));
  }, [calls, results]);
  const commandExits = failedCalls.every(call =>
    isNativeCommandTool(call.name) && !!results.get(call.id)?.commandOutcome?.exitCode,
  );
  const waitingApproval = running && entries.some(({ call }) =>
    !results.has(call.id) && pendingApproval?.has(call.id),
  );
  const awaitingInput = waitingApproval ||
    running && entries.some(({ call, definition }) =>
      !results.has(call.id) && definition?.executionKind === "interaction",
    );
  const current = running ? entries.findLast(({ call }) => !results.has(call.id)) : undefined;
  const progress = current?.call.cliActivity;
  const currentAction = compact ? undefined : current && (
    (progress?.kind === "progress" ? progress.runningLabel : undefined) ||
    compactCommandPreview(current.call) ||
    (current.definition && localizeMetadata(current.definition, i18n.language).title) ||
    cliMcpLabel(current.call) ||
    current.cli?.label || current.call.title
  );
  const activityLabel = waitingApproval ? label("等待审批", "Waiting for approval")
    : awaitingInput ? t("conversations.activity.waiting")
    : running || props.status === "complete" || finalStarted ? (elapsed ?? props.label)
    : props.status === "denied" ? t("tools.activity.stopped")
    : props.label;
  const open = awaitingInput ? true : revealed ?? savedOpen ??
    (compact || finalStarted && props.collapseOnComplete !== false ? false : undefined);
  const showFailures = !running && filterFailures && failedCalls.length > 0;
  const visibleItems: readonly ProcessItem[] = showFailures
    ? [{ kind: "tools", id: `${turnId ?? failedCalls[0]!.id}-failed`, calls: failedCalls, thoughts: [] }]
    : items;
  const activityClass = elapsed && activityLabel === elapsed ? "process-elapsed-activity" : undefined;
  return (
    <AgentActivity
      {...props}
      {...(activityClass ? { className: [props.className, activityClass].filter(Boolean).join(" ") } : {})}
      label={activityLabel}
      status={awaitingInput ? "waiting" : props.status}
      summary={currentAction}
      expandedActions={!running && failedCalls.length > 0 ? (
        <Button variant="ghost" size="small" className="process-trace-filter" aria-pressed={showFailures}
          onClick={() => setFilterFailures(!showFailures)}>
          {showFailures ? t("tools.activity.showAll") : t(commandExits ? "tools.activity.nonzero" : "tools.activity.failures", { count: failedCalls.length })}
        </Button>
      ) : undefined}
      {...(open === undefined ? {} : { open })}
      onUserOpenChange={(value) => {
        if (turnId) choices?.set("turn", turnId, value);
        setRevealed(value);
        if (!value) setFilterFailures(false);
      }}
      items={renderItems(visibleItems, showFailures)}
    >
      {children}
    </AgentActivity>
  );
}
