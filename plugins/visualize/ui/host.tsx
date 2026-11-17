import React from "react";
import type { PluginSurfaceSnapshot } from "@yomni/contracts";
import type { VisualizationReference } from "../src/reference";
import { visualizationTheme } from "../src/runtime";
import {
  VisualizationFrame,
  type VisualizationApi,
} from "./VisualizationFrame";
// @ts-expect-error CSS is embedded in this plugin's ShadowRoot.
import css from "./visualization.css";
export default function VisualizationPanel({
  api,
  snapshot,
}: {
  api: VisualizationApi;
  snapshot: PluginSurfaceSnapshot;
}) {
  const data = snapshot.view.data as { reference: VisualizationReference };
  const colors = snapshot.theme?.colors;
  const palette = Object.entries(colors ?? {})
    .map(([key, value]) => `--yomni-${key}:${value};`)
    .join("");
  return (
    <>
      <style>
        {css +
          `:host{color-scheme:${snapshot.theme?.mode ?? "light"};${palette}--yomni-accent:${snapshot.theme?.accent ?? "#4141fd"};}`}
      </style>
      <VisualizationFrame
        reference={data.reference}
        api={api}
        locale={snapshot.locale}
        theme={visualizationTheme(
          snapshot.theme?.mode ?? "light",
          Object.fromEntries(
            Object.entries(colors ?? {}).map(([key, value]) => [
              `--yomni-${key}`,
              value,
            ]),
          ),
        )}
      />
    </>
  );
}
