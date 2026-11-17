import { useTranslation } from "react-i18next";
import type { RunMetrics } from "@yomni/contracts";
import { AgentContextUsage } from "@yomni/ui/agent-context-usage";
import { useLayoutEffect, useRef, useState } from "react";
/** The desktop and component library render the same request-context view. */
export function ContextUsage({
  context,
  compacting,
  model,
}: {
  context?: RunMetrics["context"];
  compacting?: boolean;
  model?: string | undefined;
}) {
  const { i18n } = useTranslation();
  const anchor = useRef<HTMLSpanElement>(null);
  const [boundary, setBoundary] = useState<Element | null>(null);
  useLayoutEffect(() => {
    setBoundary(
      anchor.current?.closest(".yomni-chat-app-main, .yomni-panel-dock-content") ??
        null,
    );
  }, [context !== undefined]);
  if (!context) return null;
  return (
    <span ref={anchor} style={{ display: "contents" }}>
      <AgentContextUsage
        context={context}
        compacting={compacting}
        model={model}
        collisionBoundary={boundary}
        locale={i18n.language.startsWith("zh") ? "zh" : "en"}
      />
    </span>
  );
}
