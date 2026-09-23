import type { ToolPresentation } from "@modera/contracts";

/**
 * Constructors for the presentation hints a plugin attaches to its own tools.
 *
 * The registry itself is deliberately not shared: each plugin declares the
 * hints for the tool ids it owns, so one plugin never has to know another
 * plugin's tool ids.
 */

/** One result field rendered as a metric on the tool card. */
export function metric(
  path: string,
  label: string,
  labelEn: string,
  format: "count" | "chars" | "number" | "ms" = "number",
): {
  path: string;
  label: string;
  labelEn: string;
  format: "count" | "chars" | "number" | "ms";
} {
  return { path, label, labelEn, format };
}

/**
 * The two field names plugins commonly use for a text payload. Frozen because
 * it is handed to several definitions at once.
 */
export const chars: readonly {
  path: string;
  label: string;
  labelEn: string;
  format: "count" | "chars" | "number" | "ms";
}[] = Object.freeze([
  metric("text", "字符", "chars", "chars"),
  metric("content", "字符", "chars", "chars"),
]);

/** A presentation hint with the fields every tool card expects. */
export function item(
  icon: ToolPresentation["icon"],
  tone: ToolPresentation["tone"],
  kind: ToolPresentation["kind"],
  targets: string[],
  metrics: ToolPresentation["metrics"] = [],
): ToolPresentation {
  return { icon, tone, kind, targets, metrics };
}
