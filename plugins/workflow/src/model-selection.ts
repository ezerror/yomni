import type { ModelSelection, PluginSchedulingApi } from "@anypal/contracts";
import type { WorkflowContextMode, WorkflowGraph, WorkflowNode } from "./graph";

export type WorkflowModelOption = Awaited<
  ReturnType<NonNullable<PluginSchedulingApi["options"]>>
>["models"][number];

/** Resolve node overrides against the same public model metadata used by the editor. */
export function resolveWorkflowNodeSelection(
  base: ModelSelection,
  node: Pick<
    WorkflowNode,
    "profileId" | "model" | "reasoningEffort" | "cliReasoning"
  >,
  models: readonly WorkflowModelOption[],
  contextMode: WorkflowContextMode = "handoff",
): ModelSelection {
  const overrides = contextMode === "shared" ? {} : node;
  const { cliReasoning: inheritedCliReasoning, ...apiBase } = base;
  const selection = {
    ...apiBase,
    ...(overrides.profileId ? { profileId: overrides.profileId } : {}),
    ...(overrides.model ? { model: overrides.model } : {}),
    ...(overrides.reasoningEffort
      ? { reasoningEffort: overrides.reasoningEffort }
      : {}),
  };
  const profile = models.find((item) => item.profileId === selection.profileId);
  if (!profile?.models.includes(selection.model))
    throw new Error(
      "Choose an available model configuration and model for this task.",
    );
  const efforts = profile.efforts?.[selection.model];
  const cli = profile.cliReasoningOptions !== undefined;
  if (!cli && !efforts?.length)
    throw new Error(
      "Reasoning options for this model are unavailable. Refresh the workflow and choose an available model.",
    );
  const preferred = profile.defaultEfforts?.[selection.model];
  const resolved: ModelSelection = {
    ...selection,
    reasoningEffort: efforts?.includes(selection.reasoningEffort)
      ? selection.reasoningEffort
      : preferred && efforts?.includes(preferred)
        ? preferred
        : (efforts?.[0] ?? "none"),
  };
  if (!cli) return resolved;
  const nativeOptions = profile.cliReasoningOptions?.[selection.model] ?? [];
  const candidate =
    overrides.cliReasoning !== undefined
      ? overrides.cliReasoning || undefined
      : overrides.reasoningEffort !== undefined
        ? overrides.reasoningEffort
        : inheritedCliReasoning;
  return candidate !== undefined &&
    nativeOptions.some((option) => option.id === candidate)
    ? { ...resolved, cliReasoning: candidate }
    : resolved;
}

/** Keep inheritance implicit; repair only explicit effort values that no longer fit. */
export function normalizeWorkflowNodeSelections(
  graph: WorkflowGraph,
  base: ModelSelection,
  models: readonly WorkflowModelOption[],
  contextMode: WorkflowContextMode,
): WorkflowGraph {
  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      if (node.kind && node.kind !== "agent") return node;
      const selection = resolveWorkflowNodeSelection(
        base,
        node,
        models,
        contextMode,
      );
      if (contextMode === "shared") return node;
      const profile = models.find(
        (item) => item.profileId === selection.profileId,
      );
      const { cliReasoning: _cliReasoning, ...apiNode } = node;
      if (profile?.cliReasoningOptions === undefined)
        return node.reasoningEffort !== undefined
          ? { ...apiNode, reasoningEffort: selection.reasoningEffort }
          : apiNode;
      return node.cliReasoning !== undefined ||
        node.reasoningEffort !== undefined
        ? {
            ...node,
            ...(node.reasoningEffort !== undefined
              ? { reasoningEffort: selection.reasoningEffort }
              : {}),
            cliReasoning: selection.cliReasoning ?? "",
          }
        : node;
    }),
  };
}
