import { delegationResultId } from "./delegation-result";
import { VirtualTurn } from "./VirtualTurn";
import { ChevronRight } from "@anypal/ui/icons";
import { AgentDisclosure } from "@anypal/ui";
import { useTranslation } from "react-i18next";
import { useEffect, useRef, useState } from "react";
import type { ChatMessage, ToolCall, ToolDefinition } from "@anypal/contracts";
import { toolResult } from "./toolPresentation";
import "./tools.css";
import "./tool-cards.css";
import { ToolPresentationSlot } from "../plugin-ui/ToolPresentationSlot";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";
import { localizeMetadata } from "@anypal/contracts";
import { ToolCard } from "./ToolCard";
import { cliToolPresentation } from "./cliToolPresentation";
import { DelegationToolCard } from "./DelegationToolCard";
import { parsedResult } from "./toolPresentation";
export function ToolTimeline({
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
}: {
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
}): React.JSX.Element | null {
  const { t, i18n } = useTranslation("core");
  const { tools, toolsReady } = usePluginUi();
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
  const toggle = (id: string, value: boolean) => {
    manual.current.set(id, value);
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
    if (
      running &&
      calls.at(-1)?.name === "approve_plan" &&
      pendingId &&
      !manual.current.has(pendingId)
    )
      setExpanded((current) =>
        current.has(pendingId) ? current : new Set([...current, pendingId]),
      );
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
  const content = (
    <>
      {calls.map((call, index) => {
        const message = results?.get(call.id);
        const result = toolResult(message);
        const definition = (definitions ?? tools).find(
          (tool) => tool.id === call.name.replace(/-/g, "_"),
        );
        const awaitingInput = awaitingInteraction(call);
        const cli = cliToolPresentation(
          call.name,
          i18n.language.startsWith("zh"),
        );
        const state = message
          ? result.failed
            ? "failed"
            : "done"
          : running
            ? "running"
            : "interrupted";
        const fallback = (
          <ToolCard
            key={call.id}
            call={call}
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
            zh={i18n.language.startsWith("zh")}
            open={expanded.has(call.id)}
            onToggle={(value) => toggle(call.id, value)}
            renderResult={(fallback) =>
              renderResult ? renderResult(call, fallback) : fallback
            }
          />
        );
        const output = parsedResult(message);
        const childId = delegationResultId(output);
        if (
          childId &&
          definition?.requiredPermissions.includes("pal.runs.delegate") &&
          !result.failed
        )
          return (
            <VirtualTurn
              key={call.id}
              estimate={44}
              initialVisible={index >= calls.length - 4}
              pinned={!message || expanded.has(call.id)}
            >
              <DelegationToolCard
                call={call}
                childId={childId}
                open={expanded.has(call.id)}
                onToggle={(value) => toggle(call.id, value)}
                fallback={fallback}
              />
            </VirtualTurn>
          );
        const card = renderResult ? (
          fallback
        ) : (
          <ToolPresentationSlot
            phase="result"
            callId={call.id}
            preview={
              call.input &&
              typeof call.input === "object" &&
              "__streamingPreview" in call.input
                ? (call.input as {
                    __streamingPreview?: import("@anypal/contracts").ToolInputPreview;
                  }).__streamingPreview
                : undefined
            }
            state={state}
            open={awaitingInput || expanded.has(call.id)}
            onOpenChange={(value) => toggle(call.id, value)}
            fallback={fallback}
          />
        );
        return (
          <VirtualTurn
            key={call.id}
            estimate={44}
            initialVisible={index >= calls.length - 4}
            pinned={!message || expanded.has(call.id)}
          >
            {card}
          </VirtualTurn>
        );
      })}
    </>
  );
  if (standalone)
    return <div className="tool-interaction-standalone">{content}</div>;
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
        {t("tools.count", { count: calls.length })}
        <ChevronRight size={12} />
      </summary>
      <AgentDisclosure open={visibleGroup}>
        <div className="tool-timeline-list">{content}</div>
      </AgentDisclosure>
    </details>
  );
}
