import { delegationResultId } from "./delegation-result";
import { VirtualTurn } from "./VirtualTurn";
import { ChevronRight } from "@yomni/ui/icons";
import { AgentDisclosure } from "@yomni/ui/agent-disclosure";
import { AgentToolFailureCount } from "@yomni/ui/agent-activity";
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
import { cliToolPresentation } from "./cliToolPresentation";
import { isNativeCommandTool } from "./commandDisplay";
import { DelegationToolCard } from "./DelegationToolCard";
import { parsedResult } from "./toolPresentation";
import { toolExecutionOrigin } from "./tool-execution-origin";
import type { ConversationFindMatch } from "./conversation-find-documents";
import { ConversationDisclosureContext } from "./conversation-disclosure";
import { ConversationTerminalOutputContext } from "./terminal-find-output";
import { usePendingToolCalls } from "./ToolApprovalScope";
import { toolGroupCounts } from "./tool-group-counts";
export function ToolTimeline({
  sessionId,
  calls,
  results,
  running = false,
  definitions,
  initiallyExpanded = false,
  renderResult,
  autoFollow = true,
  groupOpen = true,
  onGroupOpenChange,
  standalone = false,
  revealTool,
}: {
  sessionId?: string | undefined;
  calls: readonly ToolCall[];
  results?: ReadonlyMap<string, ChatMessage>;
  running?: boolean;
  definitions?: readonly ToolDefinition[];
  initiallyExpanded?: boolean;
  renderResult?: (call: ToolCall, fallback: React.ReactNode) => React.ReactNode;
  autoFollow?: boolean;
  groupOpen?: boolean;
  onGroupOpenChange?: (open: boolean) => void;
  standalone?: boolean;
  revealTool?: Pick<ConversationFindMatch, "toolCallId" | "fileIndex" | "diffPage"> | undefined;
}): React.JSX.Element | null {
  const { t, i18n } = useTranslation("core");
  const choices = useContext(ConversationDisclosureContext);
  const pendingApprovalCalls = usePendingToolCalls();
  const { tools, toolsReady, sessionId: slotSessionId } = usePluginUi();
  const awaitingInteraction = (call: ToolCall) =>
    running &&
    !results?.has(call.id) &&
    (definitions ?? tools).some(
      (tool) =>
        tool.id === call.name.replace(/-/g, "_") &&
        tool.executionKind === "interaction",
    );
  const waitingForInput = calls.some(awaitingInteraction);
  const [localGroupOpen, setLocalGroupOpen] = useState(groupOpen);
  const visibleGroup =
    waitingForInput || (onGroupOpenChange ? groupOpen : localGroupOpen);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(initiallyExpanded ? calls.map((c) => c.id) : []),
  );
  const manual = useRef(new Map<string, boolean>());
  const toggle = (id: string, value: boolean, remember = true) => {
    manual.current.set(id, value);
    if (remember) choices?.set("tool", id, value);
    setExpanded((current) => {
      const next = new Set(current);
      if (value) next.add(id);
      else next.delete(id);
      return next;
    });
  };
  useEffect(() => {
    if (revealTool?.toolCallId) toggle(revealTool.toolCallId, true, false);
  }, [revealTool]);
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
  const entries = calls.map((call) => ({
    call,
    definition: (definitions ?? tools).find(
      (tool) => tool.id === call.name.replace(/-/g, "_"),
    ),
    cli: cliToolPresentation(call.name, zh),
  }));
  const content = (
    <>
      {entries.map(({ call, definition, cli }, index) => {
        const message = results?.get(call.id);
        const origin = toolExecutionOrigin(call, !!definition, message);
        const source =
          origin === "codex"
            ? t("tools.source.codexNative")
            : origin === "claude"
              ? t("tools.source.claudeNative")
              : origin === "yomni"
                ? t("tools.source.yomniPlugin")
                : undefined;
        const awaitingInput = awaitingInteraction(call);
        const state = processToolState(call, message, running);
        const awaitingApproval = state === "running" && (pendingApprovalCalls?.has(call.id) ?? false);
        const nativeCommand = isNativeCommandTool(call.name);
        const contributedTerminal = definition?.presentation?.kind === "terminal" && !nativeCommand;
        const terminal = contributedTerminal || nativeCommand;
        const open =
          manual.current.get(call.id) ??
          choices?.get("tool", call.id) ??
          (expanded.has(call.id) || (terminal && state === "running" && !awaitingApproval));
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
            renderResult={(fallback) =>
              renderResult ? renderResult(call, fallback) : fallback
            }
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
              estimate={44}
              initialVisible={index >= calls.length - 4}
              pinned={!message || expanded.has(call.id)}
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
            estimate={44}
            initialVisible={index >= calls.length - 4}
            pinned={!message || expanded.has(call.id)}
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
  if (standalone)
    return <div className="tool-interaction-standalone">{content}</div>;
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
          if (onGroupOpenChange) onGroupOpenChange(!visibleGroup);
          else setLocalGroupOpen(!visibleGroup);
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
