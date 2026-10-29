import type { ToolContext, ToolInputPreview } from "@anypal/contracts";
import {
  WORKFLOW_REASONING_EFFORTS,
  type WorkflowEdge,
  type WorkflowGraph,
  type WorkflowNode,
} from "./graph";

type Pending = { raw: string; updatedAt: number };

/** Reads only complete top-level array entries. Partial arguments never become executable input. */
function arrayEntries(raw: string, field: string, limit: number): unknown[] {
  let quoted = false;
  let escaped = false;
  let depth = 0;
  let start = -1;
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') {
      if (depth === 1 && raw.slice(index).startsWith(`"${field}"`)) {
        const tail = raw.slice(index + field.length + 2);
        const match = /^\s*:\s*\[/.exec(tail);
        if (match) start = index + field.length + 2 + match[0].length;
      }
      quoted = true;
    } else if (char === "{" || char === "[") depth++;
    else if (char === "}" || char === "]") depth--;
    if (start >= 0) break;
  }
  if (start < 0) return [];
  const entries: unknown[] = [];
  let entryStart = -1;
  let nesting = 0;
  quoted = false;
  escaped = false;
  for (
    let index = start;
    index < raw.length && entries.length < limit;
    index++
  ) {
    const char = raw[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') {
      quoted = true;
      continue;
    }
    if (char === "]" && nesting === 0) break;
    if (char === "{" || char === "[") {
      if (nesting === 0) entryStart = index;
      nesting++;
    } else if (char === "}" || char === "]") {
      nesting--;
      if (nesting === 0 && entryStart >= 0) {
        try {
          entries.push(JSON.parse(raw.slice(entryStart, index + 1)));
        } catch {
          /* Ignore unfinished entries. */
        }
        entryStart = -1;
      }
    }
  }
  return entries;
}

function stringField(raw: string, field: string): string | undefined {
  const match = new RegExp(`"${field}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`).exec(
    raw,
  );
  if (!match) return undefined;
  try {
    return JSON.parse(`"${match[1]}"`) as string;
  } catch {
    return undefined;
  }
}

function previewGraph(raw: string): WorkflowGraph | undefined {
  const nodes: WorkflowNode[] = [];
  for (const value of arrayEntries(raw, "nodes", 31)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const item = value as Record<string, unknown>;
    if (
      typeof item.id !== "string" ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(item.id) ||
      typeof item.label !== "string" ||
      !item.label.trim() ||
      nodes.some((node) => node.id === item.id)
    )
      continue;
    const kind =
      item.kind === "trigger" ||
      item.kind === "script" ||
      item.kind === "condition"
        ? item.kind
        : "agent";
    const executor =
      item.executor &&
      typeof item.executor === "object" &&
      !Array.isArray(item.executor)
        ? (item.executor as Record<string, unknown>)
        : undefined;
    const script =
      item.script &&
      typeof item.script === "object" &&
      !Array.isArray(item.script)
        ? (item.script as Record<string, unknown>)
        : undefined;
    const condition =
      item.condition &&
      typeof item.condition === "object" &&
      !Array.isArray(item.condition)
        ? (item.condition as Record<string, unknown>)
        : undefined;
    const position =
      item.position &&
      typeof item.position === "object" &&
      !Array.isArray(item.position)
        ? (item.position as Record<string, unknown>)
        : undefined;
    nodes.push({
      id: item.id,
      label: item.label.slice(0, 120),
      kind,
      ...(kind === "trigger" ? { trigger: { type: "manual" as const } } : {}),
      ...(kind === "agent" &&
      typeof executor?.source === "string" &&
      typeof executor.id === "string"
        ? {
            executor: {
              source: executor.source.slice(0, 200),
              id: executor.id.slice(0, 200),
            },
          }
        : {}),
      prompt: typeof item.prompt === "string" ? item.prompt.slice(0, 300) : "",
      ...(typeof item.instructions === "string"
        ? { instructions: item.instructions.slice(0, 180) }
        : {}),
      description:
        typeof item.description === "string"
          ? item.description.slice(0, 180)
          : "",
      ...(typeof item.profileId === "string"
        ? { profileId: item.profileId.slice(0, 100) }
        : {}),
      ...(typeof item.model === "string"
        ? { model: item.model.slice(0, 100) }
        : {}),
      ...(typeof item.cliReasoning === "string"
        ? { cliReasoning: item.cliReasoning.slice(0, 100) }
        : {}),
      ...(WORKFLOW_REASONING_EFFORTS.some(
        (value) => value === item.reasoningEffort,
      )
        ? {
            reasoningEffort: item.reasoningEffort as NonNullable<
              WorkflowNode["reasoningEffort"]
            >,
          }
        : {}),
      ...(kind === "script" && script
        ? {
            script: {
              executable:
                typeof script.executable === "string"
                  ? script.executable.slice(0, 120)
                  : "",
              args: Array.isArray(script.args)
                ? script.args
                    .filter((arg): arg is string => typeof arg === "string")
                    .slice(0, 8)
                    .map((arg) => arg.slice(0, 80))
                : [],
              timeoutMs: 300_000,
            },
          }
        : {}),
      ...(kind === "condition" && condition
        ? {
            condition: Array.isArray(condition.cases)
              ? {
                  cases: condition.cases
                    .filter((entry): entry is Record<string, unknown> =>
                      Boolean(
                        entry &&
                          typeof entry === "object" &&
                          !Array.isArray(entry),
                      ),
                    )
                    .slice(0, 8)
                    .map((entry, index) => ({
                      id:
                        typeof entry.id === "string"
                          ? entry.id.slice(0, 32)
                          : `case-${index + 1}`,
                      field:
                        entry.field === "exitCode"
                          ? ("exitCode" as const)
                          : ("output" as const),
                      operator:
                        entry.operator === "equals" ||
                        entry.operator === "notEquals" ||
                        entry.operator === "notContains"
                          ? entry.operator
                          : ("contains" as const),
                      value:
                        typeof entry.value === "string"
                          ? entry.value.slice(0, 100)
                          : "",
                    })),
                }
              : {
                  field:
                    condition.field === "exitCode"
                      ? ("exitCode" as const)
                      : ("output" as const),
                  operator:
                    condition.operator === "equals" ||
                    condition.operator === "notEquals" ||
                    condition.operator === "notContains"
                      ? condition.operator
                      : ("contains" as const),
                  value:
                    typeof condition.value === "string"
                      ? condition.value.slice(0, 100)
                      : "",
                },
          }
        : {}),
      position: {
        x:
          typeof position?.x === "number" && Number.isFinite(position.x)
            ? position.x
            : (nodes.length % 4) * 350,
        y:
          typeof position?.y === "number" && Number.isFinite(position.y)
            ? position.y
            : Math.floor(nodes.length / 4) * 240,
      },
    });
  }
  if (!nodes.length) return undefined;
  const ids = new Set(nodes.map((node) => node.id));
  const edges: WorkflowEdge[] = [];
  const inputNodes = arrayEntries(raw, "nodes", 31) as Record<
    string,
    unknown
  >[];
  const inlineEdges = inputNodes.flatMap((node) =>
    Array.isArray(node?.dependsOn)
      ? node.dependsOn.map((dependency) => ({
          ...(dependency && typeof dependency === "object" ? dependency : {}),
          target: node.id,
        }))
      : [],
  );
  for (const value of [...inlineEdges, ...arrayEntries(raw, "edges", 100)]) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const item = value as Record<string, unknown>;
    if (
      typeof item.source !== "string" ||
      typeof item.target !== "string" ||
      !ids.has(item.source) ||
      !ids.has(item.target)
    )
      continue;
    if (
      edges.some(
        (edge) =>
          edge.source === item.source &&
          edge.target === item.target &&
          edge.when === item.when,
      )
    )
      continue;
    edges.push({
      source: item.source,
      target: item.target,
      delayMs: 0,
      ...(typeof item.when === "string"
        ? { when: item.when.slice(0, 32) }
        : {}),
    });
  }
  return {
    title: stringField(raw, "title")?.slice(0, 120) ?? "正在生成工作流",
    nodes,
    edges,
  };
}

export class StreamingWorkflowPreview {
  private readonly calls = new Map<string, Pending>();

  accept(delta: string, context: ToolContext): ToolInputPreview | undefined {
    if (!context.toolCallId || context.signal.aborted) return undefined;
    const key = `${context.runId}:${context.toolCallId}`;
    const now = Date.now();
    for (const [id, item] of this.calls)
      if (now - item.updatedAt > 600_000) this.calls.delete(id);
    const item = this.calls.get(key) ?? { raw: "", updatedAt: now };
    item.raw += delta;
    item.updatedAt = now;
    if (item.raw.length > 2_000_000) {
      this.calls.delete(key);
      return undefined;
    }
    this.calls.set(key, item);
    const graph = previewGraph(item.raw);
    return graph ? { data: { workflowGraph: graph } } : undefined;
  }

  clear(context: ToolContext): void {
    if (context.toolCallId)
      this.calls.delete(`${context.runId}:${context.toolCallId}`);
  }
}
