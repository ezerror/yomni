import { ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useEffect, useRef, useState } from "react";
import type { ChatMessage, ToolCall, ToolDefinition } from "@modera/contracts";
import { toolResult } from "./toolPresentation";
import "./tools.css";
import "./tool-cards.css";
import { PluginToolResult } from "../plugin-ui/PluginToolResult";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";
import { localizeMetadata } from "@modera/contracts";
import { ToolCard } from "./ToolCard";
import { HostToolRenderer } from "../plugin-ui/HostToolRenderer";
import { cliToolPresentation } from "./cliToolPresentation";
export function ToolTimeline({
  calls,
  results,
  running = false,
  definitions,
  initiallyExpanded = false,
  renderResult,
}: {
  calls: readonly ToolCall[];
  results?: ReadonlyMap<string, ChatMessage>;
  running?: boolean;
  definitions?: readonly ToolDefinition[];
  initiallyExpanded?: boolean;
  renderResult?: (call: ToolCall, fallback: React.ReactNode) => React.ReactNode;
}): React.JSX.Element | null {
  const { t, i18n } = useTranslation("core");
  const { tools, descriptors } = usePluginUi();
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
  const pendingId = running
    ? [...calls].reverse().find((call) => !results?.has(call.id))?.id
    : undefined;
  const wasRunning = useRef(false);
  useEffect(() => {
    if (running || wasRunning.current)
      setExpanded(
        new Set([
          ...(pendingId && !manual.current.has(pendingId) ? [pendingId] : []),
          ...[...manual.current].filter(([, open]) => open).map(([id]) => id),
        ]),
      );
    wasRunning.current = running;
  }, [pendingId, running]);
  if (!calls.length) return null;
  return (
    <details className="tool-timeline" open>
      <summary>
        {t("tools.count", { count: calls.length })}
        <ChevronRight size={12} />
      </summary>
      <div className="tool-timeline-list">
        {calls.map((call) => {
          const message = results?.get(call.id);
          const result = toolResult(message);
          const definition = (definitions ?? tools).find(
            (tool) => tool.id === call.name.replace(/-/g, "_"),
          );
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
                  : (cli?.label ?? call.title ?? call.name)
              }
              state={state}
              zh={i18n.language.startsWith("zh")}
              open={expanded.has(call.id)}
              onToggle={(value) => toggle(call.id, value)}
              renderResult={(fallback) =>
                renderResult ? (
                  renderResult(call, fallback)
                ) : (
                  <PluginToolResult
                    failed={result.failed}
                    call={call}
                    onLive={() => {
                      if (
                        !manual.current.has(call.id) &&
                        !expanded.has(call.id)
                      )
                        setExpanded(
                          (current) => new Set([...current, call.id]),
                        );
                    }}
                    {...(message && !result.failed
                      ? { result: message.content }
                      : {})}
                    fallback={fallback}
                  />
                )
              }
            />
          );
          const renderer =
            !renderResult &&
            descriptors.find(
              (item) =>
                item.slot === "tool.result" &&
                item.hostRenderer &&
                item.toolNames?.includes(call.name),
            );
          return renderer ? (
            <HostToolRenderer
              key={call.id}
              descriptor={renderer}
              props={{
                call: { id: call.id, name: call.name, input: call.input },
                ...(message ? { result: message.content } : {}),
                state,
                title: definition
                  ? localizeMetadata(definition, i18n.language).title
                  : (cli?.label ?? call.title ?? call.name),
                locale: i18n.language.startsWith("zh") ? "zh" : "en",
                open: expanded.has(call.id),
                onOpenChange: (value) => toggle(call.id, value),
              }}
              fallback={fallback}
            />
          ) : (
            fallback
          );
        })}
      </div>
    </details>
  );
}
