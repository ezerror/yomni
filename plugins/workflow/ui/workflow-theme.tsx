import React, { type CSSProperties, type ReactNode } from "react";
import type { PluginSurfaceSnapshot } from "@anypal/contracts";
import { UiProvider } from "@anypal/ui";
import uiCss from "@anypal/ui/styles.css";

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
      .map(([key, value]) => [`--mu-${key}`, value]),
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
