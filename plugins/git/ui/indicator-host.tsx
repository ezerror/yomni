import React from "react";
import type { PluginToolRendererProps } from "@anypal/contracts";
import { TurnChangeIndicator } from "./TurnChangeIndicator";
// @ts-expect-error Plugin-owned styles are embedded in the trusted host renderer.
import css from "./turn-changes.css";

export default function IndicatorHost(props: PluginToolRendererProps) {
  return (
    <>
      <style>{css}</style>
      <TurnChangeIndicator {...props} />
    </>
  );
}
