import {
  AgentActivity,
  type AgentActivityProps,
  type AgentActivityItem,
} from "@yomni/ui/agent-activity";
import { localizeMetadata, type ChatMessage, type ToolDefinition } from "@yomni/contracts";
import type { ProcessItem } from "./processProjection";
import { usePluginUi } from "@yomni/ui-runtime";
import { Button } from "@yomni/ui/primitives";
import { useContext, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ConversationFindMatch } from "./conversation-find-documents";
import { failedToolIds } from "./process-tool-state";
import { ConversationDisclosureContext } from "./conversation-disclosure";
import { cliMcpLabel, cliToolPresentation } from "./cliToolPresentation";
import { compactCommandPreview, isNativeCommandTool, nativeCommandDetails } from "./commandDisplay";
import { toolGroupCounts } from "./tool-group-counts";
import { usePendingToolCalls } from "./ToolApprovalScope";

export function ProcessActivity({
  items,
  renderItems,
  results,
  running,
  definitions,
  children,
  findMatch,
  turnId,
  elapsed,
  compact = false,
  finalStarted = false,
  ...props
}: Omit<AgentActivityProps, "items" | "failedToolCount" | "onInspectFailedTools"> & {
  items: readonly ProcessItem[];
  renderItems: (items: readonly ProcessItem[]) => AgentActivityItem[];
  elapsed?: string | undefined;
  results: ReadonlyMap<string, ChatMessage>;
  running: boolean;
  definitions?: readonly ToolDefinition[] | undefined;
  findMatch?: ConversationFindMatch | undefined;
  turnId?: string | undefined;
  compact?: boolean;
  finalStarted?: boolean;
}) {
  const { tools } = usePluginUi();
  const { t, i18n } = useTranslation("core");
  const pendingApproval = usePendingToolCalls();
  const choices = useContext(ConversationDisclosureContext);
  const savedOpen = turnId ? choices?.get("turn", turnId) : undefined;
  const [revealed, setRevealed] = useState<boolean>();
  const [filterFailures, setFilterFailures] = useState(false);
  const [showEarlier, setShowEarlier] = useState(false);
  const [retainedStart, setRetainedStart] = useState<number>();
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
      cli: cliToolPresentation(call.name, i18n.language.startsWith("zh")),
    }));
  }, [calls, definitions, tools, i18n.language]);
  const counts = useMemo(() => toolGroupCounts(entries), [entries]);
  const failedCalls = useMemo(() => {
    const failures = new Set(failedToolIds(calls, results));
    return calls.filter(call => failures.has(call.id));
  }, [calls, results]);
  const commandExits = failedCalls.every(call =>
    isNativeCommandTool(call.name) && !!results.get(call.id)?.commandOutcome?.exitCode,
  );
  const awaitingInput =
    running && entries.some(({ call, definition }) =>
      !results.has(call.id) && (pendingApproval?.has(call.id) || definition?.executionKind === "interaction"),
    );
  const current = running ? entries.findLast(({ call }) => !results.has(call.id)) : undefined;
  const progress = current?.call.cliActivity;
  const currentAction = current && (
    (compact && progress?.kind === "progress" ? progress.runningLabel : undefined) ||
    (compact ? compactCommandPreview(current.call) : nativeCommandDetails(current.call)?.command?.split(/\r?\n/, 1)[0]) ||
    (current.definition && localizeMetadata(current.definition, i18n.language).title) ||
    (compact && cliMcpLabel(current.call)) ||
    current.cli?.label || current.call.title
  );
  const totals = [...counts].map(([category, count]) =>
    t(category === "other" ? "tools.count" : `tools.group.${category}`, { count }),
  );
  const summary = currentAction || [...totals, elapsed].filter(Boolean).join(" · ");
  const compactLabel = awaitingInput ? t("conversations.activity.waiting")
    : running && !finalStarted ? t("conversations.activity.running")
    : props.status === "complete" || finalStarted ? (elapsed ?? props.label)
    : props.status === "denied" ? t("tools.activity.stopped")
    : props.label;
  const open = awaitingInput ? true : revealed ?? savedOpen ??
    (compact && finalStarted && props.collapseOnComplete !== false ? false : undefined);
  const recentStart = running && !compact ? Math.max(0, items.length - 3) : 0;
  const start = showEarlier ? 0 : Math.min(retainedStart ?? recentStart, recentStart);
  const showFailures = !running && filterFailures && failedCalls.length > 0;
  const visibleItems: readonly ProcessItem[] = showFailures
    ? [{ kind: "tools", id: `${turnId ?? failedCalls[0]!.id}-failed`, calls: failedCalls, thoughts: [] }]
    : start === 0 ? items : items.filter((item, index) => {
        if (index >= start) return true;
        if (item.kind === "message") return item.message.id === findMatch?.messageId;
        return item.calls.some(call =>
          !results.has(call.id) || call.id === findMatch?.toolCallId || choices?.get("tool", call.id),
        );
      });
  const earlier = items.length - visibleItems.length;
  const lastItem = items.at(-1);
  const showLiveGroup = compact && running && !awaitingInput && !finalStarted &&
    (!!current || (lastItem?.kind === "tools" && lastItem.calls.at(-1)?.cliActivity?.kind !== "image-view"));
  const activityClass = showLiveGroup ? "cli-live-tool-activity"
    : compact && elapsed && compactLabel === elapsed ? "cli-elapsed-activity"
    : undefined;
  return (
    <AgentActivity
      {...props}
      {...(activityClass ? { className: [props.className, activityClass].filter(Boolean).join(" ") } : {})}
      label={compact ? compactLabel : props.label}
      status={awaitingInput ? "waiting" : props.status}
      summary={compact ? currentAction : summary}
      expandedActions={running && (earlier > 0 || (showEarlier && recentStart > 0)) ? (
        <Button variant="ghost" size="small" className="process-trace-filter" data-activity-review aria-expanded={showEarlier} onClick={() => {
          setRetainedStart(undefined);
          setShowEarlier(!showEarlier);
        }}>
          {t(showEarlier ? "tools.group.showRecent" : "tools.activity.earlier")}
        </Button>
      ) : !compact && !running && failedCalls.length > 0 ? (
        <Button variant="ghost" size="small" className="process-trace-filter" aria-pressed={showFailures}
          onClick={() => setFilterFailures(!showFailures)}>
          {showFailures ? t("tools.activity.showAll") : t(commandExits ? "tools.activity.nonzero" : "tools.activity.failures", { count: failedCalls.length })}
        </Button>
      ) : undefined}
      {...(open === undefined ? {} : { open })}
      onUserOpenChange={(value) => {
        if (turnId) choices?.set("turn", turnId, value);
        setRevealed(value);
        if (value && running) setRetainedStart(start);
        if (!value) setFilterFailures(false);
      }}
      items={renderItems(visibleItems)}
    >
      {children}
    </AgentActivity>
  );
}
