import React from "react";
import type { PluginToolRendererProps } from "@pal/contracts";
import { TurnChangeIndicator } from "./TurnChangeIndicator";
// @ts-expect-error Plugin-owned styles are embedded in the trusted host renderer.
import css from "./turn-changes.css";
// @ts-expect-error Tooltip styles are embedded in the trusted host renderer.
import tooltipCss from "@pal/ui/tooltip.css";

export default function IndicatorHost(props: PluginToolRendererProps) {
  return (
    <>
      <style>{css + tooltipCss}</style>
      <TurnChangeIndicator {...props} />
    </>
  );
}
