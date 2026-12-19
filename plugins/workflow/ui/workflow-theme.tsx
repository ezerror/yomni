import React, { type CSSProperties, type ReactNode } from "react";
import type { PluginSurfaceSnapshot } from "@yomni/contracts";
import { UiProvider } from "@yomni/ui";
import uiCss from "@yomni/ui/host-styles.css";

export function WorkflowTheme({
  snapshot,
  overlayRoot,
  children,
  className,
}: {
  snapshot: PluginSurfaceSnapshot;
  overlayRoot?: HTMLElement;
  children: ReactNode;
  className?: string;
}) {
  const style = Object.fromEntries(
    Object.entries(snapshot.theme?.colors ?? {})
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [`--yomni-${key}`, value]),
  ) as CSSProperties;
  return (
    <UiProvider
      inheritTheme
      theme={snapshot.theme?.mode ?? "light"}
      accent={snapshot.theme?.accent}
      density="compact"
      locale={snapshot.locale.startsWith("zh") ? "zh-CN" : "en"}
      portalContainer={overlayRoot}
      style={style}
      className={className}
    >
      <style>{uiCss}</style>
      {children}
    </UiProvider>
  );
}
