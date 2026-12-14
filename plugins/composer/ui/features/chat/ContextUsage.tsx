import { useTranslation } from "react-i18next";
import type { RunMetrics } from "@yomni/contracts";
import { AgentContextUsage } from "@yomni/ui/agent-context-usage";
import { useLayoutEffect, useRef, useState } from "react";
/** The desktop and component library render the same request-context view. */
export function ContextUsage({
  context,
  compacting,
  model,
  sessionMetrics,
  liveMetrics,
}: {
  context?: RunMetrics["context"];
  sessionMetrics?: RunMetrics | undefined;
  liveMetrics?: RunMetrics | undefined;
  compacting?: boolean;
  model?: string | undefined;
}) {
  const { i18n } = useTranslation();
  const anchor = useRef<HTMLSpanElement>(null);
  const [boundary, setBoundary] = useState<Element | null>(null);
  const metrics = sessionMetrics ?? liveMetrics;
  const hasUsage = !!metrics && metrics.usage.inputTokens + metrics.usage.outputTokens > 0;
  useLayoutEffect(() => {
    setBoundary(
      anchor.current?.closest(".yomni-chat-app-main, .yomni-panel-dock-content") ??
        null,
    );
  }, [context !== undefined, hasUsage]);
  if (!context && !hasUsage) return null;
  return (
    <span ref={anchor} style={{ display: "contents" }}>
      <AgentContextUsage
        context={context ?? { inputTokens: 0, inputBudget: 0 }}
        totals={hasUsage && metrics ? {
          usage: metrics.usage, estimated: metrics.usageSource === "estimate",
          scope: sessionMetrics ? "session" : "turn",
        } : undefined}
        compacting={compacting}
        model={model}
        collisionBoundary={boundary}
        locale={i18n.language.startsWith("zh") ? "zh" : "en"}
      />
    </span>
  );
}
