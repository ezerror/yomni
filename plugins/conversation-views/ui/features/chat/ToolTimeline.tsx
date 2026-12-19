import { delegationResultId } from "./delegation-result";
import { VirtualTurn } from "./VirtualTurn";
import { webPageHost } from "@yomni/ui/agent-tool-results";
import { Globe, MousePointer2, SquareTerminal } from "@yomni/ui/icons";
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
import { processToolState } from "./process-tool-state";
import "./tools.css";
import "./tool-cards.css";
import { ToolPresentationSlot } from "@yomni/ui-runtime";
import { usePluginUi } from "@yomni/ui-runtime";
import { localizeMetadata } from "@yomni/contracts";
import { ToolCard } from "./ToolCard";
import { AgentToolGroup } from "@yomni/ui/agent-activity";
import { cliMcpLabel, cliToolPresentation } from "./cliToolPresentation";
import { compactCommandPreview, isNativeCommandTool } from "./commandDisplay";
import { DelegationToolCard } from "./DelegationToolCard";
import { parsedResult } from "./toolPresentation";
import { toolExecutionOrigin } from "./tool-execution-origin";
import type { ConversationFindMatch } from "./conversation-find-documents";
import { ConversationDisclosureContext } from "./conversation-disclosure";
import { ConversationTerminalOutputContext } from "./terminal-find-output";
import { usePendingToolCalls } from "./ToolApprovalScope";
import { nativeWebAction } from "./native-web";
import { toolGroupSummary } from "./tool-group-counts";
export function ToolTimeline({
  sessionId,
  calls,
  results,
  running = false,
  currentActivity = false,
  definitions,
  initiallyExpanded = false,
  reasoning,
  renderResult,
  autoFollow = true,
  groupOpen,
  onGroupOpenChange,
  revealTool,
}: {
  sessionId?: string | undefined;
  calls: readonly ToolCall[];
  results?: ReadonlyMap<string, ChatMessage>;
  running?: boolean;
  currentActivity?: boolean;
  definitions?: readonly ToolDefinition[];
  initiallyExpanded?: boolean;
  reasoning?: ReactNode;
  renderResult?: (call: ToolCall, fallback: React.ReactNode) => React.ReactNode;
  autoFollow?: boolean;
  groupOpen?: boolean | undefined;
  onGroupOpenChange?: (open: boolean) => void;
  revealTool?: Pick<ConversationFindMatch, "toolCallId" | "fileIndex" | "diffPage"> | undefined;
}): React.JSX.Element | null {
  const { t, i18n } = useTranslation("core");
  const label = useLabel();
  const choices = useContext(ConversationDisclosureContext);
  const pendingApprovalCalls = usePendingToolCalls();
  const { tools, toolsReady, sessionId: slotSessionId } = usePluginUi({ select: "tools" });
  const [localGroupOpen, setLocalGroupOpen] = useState(groupOpen);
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
  const allEntries = calls.map((call) => {
    const definition = (definitions ?? tools).find(
      (tool) => tool.id === call.name.replace(/-/g, "_"),
    );
    const message = results?.get(call.id);
    const state = processToolState(call, message, running);
    const awaitingInput = state === "running" && definition?.executionKind === "interaction";
    const awaitingApproval = state === "running" && !!pendingApprovalCalls?.has(call.id);
    const nativeCommand = isNativeCommandTool(call.name);
    const contributedTerminal = definition?.presentation?.kind === "terminal" && !nativeCommand;
    const childId = state !== "failed" && definition?.requiredPermissions.includes("yomni.runs.delegate")
      ? delegationResultId(parsedResult(message)) : undefined;
    const target = revealTool?.toolCallId === call.id;
    const chosenOpen = manual.current.get(call.id) ?? choices?.get("tool", call.id);
    const followTerminal = autoFollow && (contributedTerminal || nativeCommand) &&
      state === "running" && !awaitingApproval;
    const open = (target && dismissedReveal !== revealTool) ||
      (chosenOpen ?? (expanded.has(call.id) || followTerminal));
    return {
      call, message, definition, cli: cliToolPresentation(call.name, zh, call.cliActivity), state, open,
      awaitingInput, awaitingApproval, childId, contributedTerminal,
      pinned: awaitingInput || awaitingApproval || target || chosenOpen === true,
    } as const;
  });
  // Old native records sometimes retained neither a target nor any output.
  // Preserve explicit reveals, pending actions, failures and custom renderer data.
  const missing = new Set(!renderResult ? allEntries.filter(entry =>
    !entry.definition && !entry.pinned && !entry.open && entry.state === "done" &&
    !entry.message?.content.trim() && !entry.message?.toolOutputLength && nativeWebAction(entry.call)?.empty,
  ) : []);
  const entries = missing.size ? allEntries.filter(entry =>
    !missing.has(entry) || (entry === allEntries[0] && missing.size === allEntries.length),
  ) : allEntries;
  const awaitingDecision = entries.some((entry) => entry.awaitingInput || entry.awaitingApproval);
  const active = entries.findLast((entry) => entry.state === "running");
  const activityRunning = !awaitingDecision && (!!active || (running && currentActivity));
  // Mount active plugin terminals while they publish output, and expose child navigation.
  const preferredOpen = onGroupOpenChange ? groupOpen : localGroupOpen;
  const visibleGroup = preferredOpen ?? entries.some((entry) =>
    !!entry.childId || (entry.contributedTerminal && entry.state === "running"),
  );
  const changeGroupOpen = (value: boolean) => {
    if (onGroupOpenChange) onGroupOpenChange(value);
    else setLocalGroupOpen(value);
  };
  const progress = entries[0]?.call.cliActivity?.kind === "progress" &&
    (entries[0].state === "done" || entries[0].state === "running") ? entries[0] : undefined;
  const progressActivity = progress?.call.cliActivity;
  const progressLabel = !awaitingDecision && progressActivity?.kind === "progress"
    ? activityRunning ? progressActivity.runningLabel : progressActivity.completedLabel : undefined;
  const content = (
    <>
      {entries.map((entry, index) => {
        const { call, definition, cli, state, message, open, pinned, awaitingInput,
          awaitingApproval, childId, contributedTerminal } = entry;
        if (entry === progress && call.id !== revealTool?.toolCallId && !awaitingInput && !awaitingApproval) return null;
        const origin = toolExecutionOrigin(call, !!definition, message);
        const source =
          origin === "codex"
            ? t("tools.source.codexNative")
            : origin === "claude"
              ? t("tools.source.claudeNative")
              : origin === "yomni"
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
            awaitingInput={awaitingInput}
            awaitingApproval={awaitingApproval}
            zh={zh}
            open={open}
            revealDiff={revealTool?.toolCallId === call.id ? revealTool : undefined}
            onToggle={(value) => toggle(call.id, value)}
            {...(renderResult ? { renderResult: (fallback: ReactNode) => renderResult(call, fallback) } : {})}
          />
        );
        if (childId)
          return (
            <VirtualTurn
              key={call.id}
              toolCallId={call.id}
              estimate={44}
              initialVisible={entries.length <= 12 || index >= entries.length - 4}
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
        return (
          <VirtualTurn
            key={call.id}
            toolCallId={call.id}
            estimate={21}
            initialVisible={entries.length <= 12 || index >= entries.length - 4}
            pinned={!message || open || pinned}
          >
            {contributedTerminal ? (
              <TerminalToolSource callId={call.id} label={source}>{card}</TerminalToolSource>
            ) : (
              <ToolExecutionSource label={source}>{card}</ToolExecutionSource>
            )}
          </VirtualTurn>
        );
      })}
    </>
  );
  const command = active && compactCommandPreview(active.call);
  const activeLabel = active && (
    command ? label(`正在运行 ${command}`, `Running ${command}`)
      : active.definition ? localizeMetadata(active.definition, i18n.language).title
      : cliMcpLabel(active.call) || active.cli?.label || active.call.title || label("正在调用工具", "Calling a tool")
  );
  const browserOnly = entries.every(({ definition }) => definition?.presentation?.kind === "browser");
  const domains = new Set(browserOnly ? entries.flatMap(({ call }) => {
    const url = (call.input as { url?: unknown } | undefined)?.url;
    const host = typeof url === "string" && webPageHost(url);
    return host ? [host] : [];
  }) : []);
  const [domain] = domains;
  const browserSummary = browserOnly && (domains.size === 1
    ? label(`在 ${domain} 中浏览`, `Browse ${domain}`)
    : label("在浏览器中操作", "Use the browser"));
  const summary = progressLabel || browserSummary || activeLabel || (activityRunning
    ? t("conversations.activity.running")
    : toolGroupSummary(entries, label, zh ? "zh-CN" : "en"));
  if (progressLabel && entries.length === 1 && !revealTool && !awaitingDecision)
    return (
      <div className="yomni-agent-tool-group-note" dir="auto" role={activityRunning ? "status" : undefined}>
        <span data-activity-running={activityRunning || undefined}>{progressLabel}</span>
      </div>
    );
  const GroupIcon = browserOnly ? MousePointer2 : entries.every(({ cli, definition }) =>
    cli?.icon === "terminal" || definition?.presentation?.kind === "terminal")
    ? SquareTerminal
    : entries.every(({ definition, call }) => definition?.presentation?.kind === "web" || definition?.presentation?.kind === "browser" || nativeWebAction(call)) ? Globe : undefined;
  return (
    <AgentToolGroup
      icon={GroupIcon && <GroupIcon size={14} className="yomni-agent-tool-group-icon" aria-hidden="true" />}
      summary={summary}
      running={activityRunning}
      awaitingDecision={awaitingDecision}
      open={visibleGroup}
      onOpenChange={changeGroupOpen}
    >
      {content}
      {reasoning}
    </AgentToolGroup>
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
