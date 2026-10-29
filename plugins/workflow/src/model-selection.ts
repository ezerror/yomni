import type { ModelSelection, PluginSchedulingApi } from "@anypal/contracts";
import type { WorkflowContextMode, WorkflowGraph, WorkflowNode } from "./graph";

export type WorkflowModelOption = Awaited<
  ReturnType<NonNullable<PluginSchedulingApi["options"]>>
>["models"][number];

/** Resolve node overrides against the same public model metadata used by the editor. */
export function resolveWorkflowNodeSelection(
  base: ModelSelection,
  node: Pick<WorkflowNode, "profileId" | "model" | "reasoningEffort">,
  models: readonly WorkflowModelOption[],
  contextMode: WorkflowContextMode = "handoff",
): ModelSelection {
  const overrides = contextMode === "shared" ? {} : node;
  const selection = {
    ...base,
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
  if (!efforts?.length)
    throw new Error(
      "Reasoning options for this model are unavailable. Refresh the workflow and choose an available model.",
    );
  if (efforts.includes(selection.reasoningEffort)) return selection;
  const preferred = profile.defaultEfforts?.[selection.model];
  return {
    ...selection,
    reasoningEffort:
      preferred && efforts.includes(preferred) ? preferred : efforts[0]!,
  };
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
      return contextMode !== "shared" && node.reasoningEffort !== undefined
        ? { ...node, reasoningEffort: selection.reasoningEffort }
        : node;
    }),
  };
}
