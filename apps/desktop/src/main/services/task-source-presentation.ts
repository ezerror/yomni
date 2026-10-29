import type { TaskSourcePresentation } from "@anypal/contracts";

/** Validate persisted and plugin-supplied task conversation display targets. */
export function isTaskSourcePresentation(
  value: unknown,
): value is TaskSourcePresentation {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const presentation = value as Record<string, unknown>;
  if (
    typeof presentation.label !== "string" ||
    !presentation.label.trim() ||
    presentation.label.length > 80 ||
    (presentation.icon !== undefined &&
      presentation.icon !== "clock" &&
      presentation.icon !== "workflow")
  )
    return false;
  if (presentation.panel === undefined) return true;
  if (
    !presentation.panel ||
    typeof presentation.panel !== "object" ||
    Array.isArray(presentation.panel)
  )
    return false;
  const panel = presentation.panel as Record<string, unknown>;
  return (
    typeof panel.id === "string" &&
    !!panel.id &&
    panel.id.length <= 200 &&
    (panel.resource === undefined ||
      (typeof panel.resource === "string" &&
        !!panel.resource &&
        panel.resource.length <= 200))
  );
}
