import { delegationResultId } from "./delegation-result";
import { VirtualTurn } from "./VirtualTurn";
import { ChevronRight } from "@yomni/ui/icons";
import { AgentDisclosure } from "@yomni/ui/agent-disclosure";
import { AgentToolFailureCount } from "@yomni/ui/agent-activity";
import { Button } from "@yomni/ui/primitives";
import { useLabel } from "@yomni/ui/provider";
import { ToolExecutionSource } from "@yomni/ui/tool-execution";
import { useTranslation } from "react-i18next";
import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type {
  ChatMessage,
  ToolCall,
  ToolDefinition,
  ToolInputPreview,
} from "@yomni/contracts";
import { failedToolIds, processToolState } from "./process-tool-state";
import "./tools.css";
import "./tool-cards.css";
import { ToolPresentationSlot } from "@yomni/ui-runtime";
import { usePluginUi } from "@yomni/ui-runtime";
import { localizeMetadata } from "@yomni/contracts";
import { ToolCard } from "./ToolCard";
import { CliActivityGroup } from "./CliActivityGroup";
import { cliMcpLabel, cliToolPresentation } from "./cliToolPresentation";
import { compactCommandPreview, isNativeCommandTool } from "./commandDisplay";
import { DelegationToolCard } from "./DelegationToolCard";
import { parsedResult } from "./toolPresentation";
import { toolExecutionOrigin } from "./tool-execution-origin";
import type { ConversationFindMatch } from "./conversation-find-documents";
import { ConversationDisclosureContext } from "./conversation-disclosure";
import { ConversationTerminalOutputContext } from "./terminal-find-output";
import { usePendingToolCalls } from "./ToolApprovalScope";
import { cliToolGroupSummary, toolGroupCounts } from "./tool-group-counts";
export function ToolTimeline({
  sessionId,
  calls,
  results,
  running = false,
  currentActivity = false,
  definitions,
  initiallyExpanded = false,
  renderResult,
  autoFollow = true,
  recentCallLimit,
  compact = false,
  groupOpen = !compact,
  onGroupOpenChange,
  standalone = false,
  revealTool,
}: {
  sessionId?: string | undefined;
  calls: readonly ToolCall[];
  results?: ReadonlyMap<string, ChatMessage>;
  running?: boolean;
  currentActivity?: boolean;
  definitions?: readonly ToolDefinition[];
  initiallyExpanded?: boolean;
  renderResult?: (call: ToolCall, fallback: React.ReactNode) => React.ReactNode;
  autoFollow?: boolean;
  recentCallLimit?: number;
  groupOpen?: boolean;
  onGroupOpenChange?: (open: boolean) => void;
  standalone?: boolean;
  compact?: boolean;
  revealTool?: Pick<ConversationFindMatch, "toolCallId" | "fileIndex" | "diffPage"> | undefined;
}): React.JSX.Element | null {
  const { t, i18n } = useTranslation("core");
  const label = useLabel();
  const choices = useContext(ConversationDisclosureContext);
  const pendingApprovalCalls = usePendingToolCalls();
  const { tools, toolsReady, sessionId: slotSessionId } = usePluginUi();
  const [localGroupOpen, setLocalGroupOpen] = useState(groupOpen);
  const [showEarlier, setShowEarlier] = useState(false);
  const [dismissedReveal, setDismissedReveal] = useState<typeof revealTool>();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(initiallyExpanded ? calls.map((c) => c.id) : []),
  );
  const manual = useRef(new Map<string, boolean>());
  const toggle = (id: string, value: boolean) => {
    manual.current.set(id, value);
    choices?.set("tool", id, value);
    if (revealTool?.toolCallId === id) setDismissedReveal(revealTool);
    setExpanded((current) => {
      const next = new Set(current);
      if (value) next.add(id);
      else next.delete(id);
      return next;
    });
  };
  const pendingId = running ? calls.at(-1)?.id : undefined;
  const wasRunning = useRef(false);
  useEffect(() => {
    if (autoFollow && (running || wasRunning.current))
      setExpanded(
        new Set([
          ...(pendingId && !manual.current.has(pendingId) ? [pendingId] : []),
          ...[...manual.current].filter(([, open]) => open).map(([id]) => id),
        ]),
      );
    wasRunning.current = running;
  }, [pendingId, running, autoFollow, calls]);
  if (!calls.length) return null;
  const zh = i18n.language.startsWith("zh");
  const entries = calls.map((call) => {
    const definition = (definitions ?? tools).find(
      (tool) => tool.id === call.name.replace(/-/g, "_"),
    );
    const message = results?.get(call.id);
    const state = processToolState(call, message, running);
    const awaitingInput = state === "running" && definition?.executionKind === "interaction";
    const awaitingApproval = state === "running" && !!pendingApprovalCalls?.has(call.id);
    const nativeCommand = isNativeCommandTool(call.name);
    const contributedTerminal = definition?.presentation?.kind === "terminal" && !nativeCommand;
    const target = revealTool?.toolCallId === call.id;
    const chosenOpen = manual.current.get(call.id) ?? choices?.get("tool", call.id);
    const followTerminal = autoFollow && (contributedTerminal || nativeCommand) &&
      state === "running" && !awaitingApproval;
    const open = (target && dismissedReveal !== revealTool) ||
      (chosenOpen ?? (expanded.has(call.id) || followTerminal));
    return {
      call, message, definition, cli: cliToolPresentation(call.name, zh), state, open,
      awaitingInput, awaitingApproval, nativeCommand, contributedTerminal,
      pinned: awaitingInput || awaitingApproval || target || chosenOpen === true,
    } as const;
  });
  const awaitingDecision = entries.some((entry) => entry.awaitingInput || entry.awaitingApproval);
  const active = compact ? entries.findLast((entry) => entry.state === "running") : undefined;
  const activityRunning = !awaitingDecision && (!!active || (running && currentActivity));
  const visibleGroup = awaitingDecision || (onGroupOpenChange ? groupOpen : localGroupOpen);
  const changeGroupOpen = (value: boolean) => {
    if (onGroupOpenChange) onGroupOpenChange(value);
    else setLocalGroupOpen(value);
  };
  const progress = compact && !standalone && entries[0]?.call.cliActivity?.kind === "progress" &&
    (entries[0].state === "done" || entries[0].state === "running") ? entries[0] : undefined;
  const progressActivity = progress?.call.cliActivity;
  const progressLabel = !awaitingDecision && progressActivity?.kind === "progress"
    ? activityRunning ? progressActivity.runningLabel : progressActivity.completedLabel : undefined;
  let recentIds: Set<string> | undefined;
  if (running && recentCallLimit && entries.length > recentCallLimit) {
    const ordinary = entries.filter((entry) => !entry.pinned);
    const current = ordinary.findLast((entry) => entry.state === "running");
    const recent = ordinary.slice(-recentCallLimit);
    if (current && !recent.includes(current)) recent[0] = current;
    recentIds = new Set(recent.map((entry) => entry.call.id));
  }
  const earlierCount = recentIds
    ? entries.filter((entry) => !entry.pinned && !recentIds.has(entry.call.id)).length
    : 0;
  const content = (
    <>
      {earlierCount > 0 && (
        <Button
          size="small"
          variant="quiet"
          className="tool-timeline-earlier"
          data-activity-review
          aria-expanded={showEarlier}
          onClick={() => setShowEarlier(!showEarlier)}
        >
          {showEarlier ? t("tools.group.showRecent") : t("tools.group.showEarlier", { count: earlierCount })}
        </Button>
      )}
      {entries.map((entry, index) => {
        const { call, definition, cli, state, message, open, pinned, awaitingInput,
          awaitingApproval, nativeCommand, contributedTerminal } = entry;
        if (entry === progress && call.id !== revealTool?.toolCallId && !awaitingInput && !awaitingApproval) return null;
        const hidden = !showEarlier && !pinned && !!recentIds && !recentIds.has(call.id);
        // Live plugin terminals publish searchable output while their summaries are hidden.
        if (hidden && !(contributedTerminal && state === "running")) return null;
        const origin = toolExecutionOrigin(call, !!definition, message);
        const source =
          !compact && origin === "codex"
            ? t("tools.source.codexNative")
            : !compact && origin === "claude"
              ? t("tools.source.claudeNative")
              : !compact && origin === "yomni"
                ? t("tools.source.yomniPlugin")
                : undefined;
        const fallback = (
          <ToolCard
            key={call.id}
            call={call}
            sessionId={sessionId ?? slotSessionId}
            {...(message ? { message } : {})}
            {...(definition ? { definition } : {})}
            {...(cli ? { icon: cli.icon } : {})}
            label={
              definition
                ? localizeMetadata(definition, i18n.language).title
                : (cli?.label ??
                  (definitions || toolsReady ? (call.title ?? call.name) : "…"))
            }
            state={state}
            compact={compact}
            awaitingInput={awaitingInput}
            awaitingApproval={awaitingApproval}
            zh={zh}
            open={open}
            revealDiff={revealTool?.toolCallId === call.id ? revealTool : undefined}
            onToggle={(value) => toggle(call.id, value)}
            {...(renderResult ? { renderResult: (fallback: ReactNode) => renderResult(call, fallback) } : {})}
          />
        );
        const output = nativeCommand ? undefined : parsedResult(message);
        const childId = delegationResultId(output);
        if (
          childId &&
          definition?.requiredPermissions.includes("yomni.runs.delegate") &&
          state !== "failed"
        )
          return (
            <VirtualTurn
              key={call.id}
              toolCallId={call.id}
              estimate={44}
              initialVisible={index >= calls.length - 4}
              pinned={!message || open || pinned}
            >
              <ToolExecutionSource label={source}>
                <DelegationToolCard
                  call={call}
                  childId={childId}
                  open={open}
                  onToggle={(value) => toggle(call.id, value)}
                  fallback={fallback}
                />
              </ToolExecutionSource>
            </VirtualTurn>
          );
        const streaming =
          call.input &&
          typeof call.input === "object" &&
          "__streamingPreview" in call.input;
        const preview = streaming
          ? (call.input as { __streamingPreview?: ToolInputPreview })
              .__streamingPreview
          : undefined;
        const card = renderResult || awaitingApproval ? (
          fallback
        ) : (
          <ToolPresentationSlot
            phase="result"
            callId={call.id}
            preview={preview}
            awaitingRecord={
              !!streaming &&
              (!running || !preview || !Object.keys(preview).length)
            }
            state={state}
            open={awaitingInput || open}
            onOpenChange={(value) => toggle(call.id, value)}
            fallback={fallback}
          />
        );
        const row = (
          <VirtualTurn
            key={call.id}
            toolCallId={call.id}
            estimate={compact ? 21 : 44}
            initialVisible={index >= calls.length - 4}
            pinned={!message || open || pinned}
          >
            {contributedTerminal ? (
              <TerminalToolSource callId={call.id} label={source}>{card}</TerminalToolSource>
            ) : (
              <ToolExecutionSource label={source}>{card}</ToolExecutionSource>
            )}
          </VirtualTurn>
        );
        return contributedTerminal && recentCallLimit
          ? <div key={call.id} hidden={hidden}>{row}</div>
          : row;
      })}
    </>
  );
  if (standalone)
    return <div className="tool-interaction-standalone">{content}</div>;
  if (compact) {
    const command = active && compactCommandPreview(active.call);
    const activeLabel = active && (
      command ? label(`正在运行 ${command}`, `Running ${command}`)
        : active.definition ? localizeMetadata(active.definition, i18n.language).title
        : cliMcpLabel(active.call) || active.cli?.label || active.call.title || label("正在调用工具", "Calling a tool")
    );
    const summary = progressLabel || activeLabel || (activityRunning
      ? t("conversations.activity.running")
      : cliToolGroupSummary(entries, label, zh ? "zh-CN" : "en"));
    if (progressLabel && entries.length === 1 && !revealTool && !awaitingDecision)
      return (
        <div className="cli-tool-group-note" dir="auto" role={activityRunning ? "status" : undefined}>
          <span data-cli-running={activityRunning || undefined}>{progressLabel}</span>
        </div>
      );
    return (
      <CliActivityGroup
        summary={summary}
        running={activityRunning}
        awaitingDecision={awaitingDecision}
        open={visibleGroup}
        onOpenChange={changeGroupOpen}
      >
        {content}
      </CliActivityGroup>
    );
  }
  const groupLabel = [...toolGroupCounts(entries)]
    .map(([category, count]) =>
      t(category === "other" ? "tools.count" : `tools.group.${category}`, { count }),
    )
    .join(" · ");
  return (
    <details className="tool-timeline" open>
      <summary
        aria-expanded={visibleGroup}
        onClick={(event) => {
          event.preventDefault();
          changeGroupOpen(!visibleGroup);
        }}
      >
        <span>{groupLabel}</span>
        {!visibleGroup && (
          <AgentToolFailureCount count={failedToolIds(calls, results).length} />
        )}
        <ChevronRight size={12} aria-hidden="true" />
      </summary>
      <AgentDisclosure open={visibleGroup}>
        <div className="tool-timeline-list">{content}</div>
      </AgentDisclosure>
    </details>
  );
}

function TerminalToolSource({ callId, label, children }: {
  callId: string;
  label: string | undefined;
  children: ReactNode;
}) {
  const terminalOutput = useContext(ConversationTerminalOutputContext);
  const reportOutput = useCallback((output: string | undefined) => {
    terminalOutput?.set(callId, output);
  }, [callId, terminalOutput]);
  return (
    <ToolExecutionSource label={label} onTerminalOutput={terminalOutput ? reportOutput : undefined}>
      {children}
    </ToolExecutionSource>
  );
}
