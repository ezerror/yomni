import type {
  ConversationExecutorRef,
  ModelSelection,
} from "@anypal/contracts";

export const WORKFLOW_REASONING_EFFORTS: readonly ModelSelection["reasoningEffort"][] =
  ["none", "minimal", "low", "medium", "high", "xhigh", "max", "default"];

export interface WorkflowNode {
  id: string;
  label: string;
  prompt: string;
  instructions?: string;
  description: string;
  kind?: "trigger" | "agent" | "script" | "condition";
  trigger?: { type: "manual" };
  executor?: ConversationExecutorRef;
  script?: {
    executable: string;
    args: string[];
    timeoutMs: number;
    continueOnNonZero?: boolean;
  };
  condition?: WorkflowConditionRule | { cases: WorkflowConditionCase[] };
  profileId?: string;
  model?: string;
  /** API reasoning override; CLI tasks use cliReasoning instead. */
  reasoningEffort?: ModelSelection["reasoningEffort"];
  /** Empty string explicitly follows the CLI default; omission inherits the workflow. */
  cliReasoning?: string;
  position: { x: number; y: number };
}

export interface WorkflowEdge {
  source: string;
  target: string;
  delayMs: number;
  when?: string;
}

export interface WorkflowConditionRule {
  field: "output" | "exitCode";
  operator: "equals" | "notEquals" | "contains" | "notContains";
  value: string;
}
export interface WorkflowConditionCase extends WorkflowConditionRule {
  id: string;
}

export function conditionCases(
  condition: WorkflowNode["condition"],
): WorkflowConditionCase[] {
  if (!condition) return [];
  return "cases" in condition
    ? condition.cases
    : [{ id: "true", ...condition }];
}

export function conditionElseId(condition: WorkflowNode["condition"]): string {
  return condition && "cases" in condition ? "else" : "false";
}

export interface WorkflowGraph {
  title: string;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

export type WorkflowContextMode = "handoff" | "none" | "shared";

export function validateContextMode(
  graph: WorkflowGraph,
  mode: WorkflowContextMode,
): void {
  if (mode !== "shared") return;
  const executors = new Set(
    graph.nodes
      .filter((node) => !node.kind || node.kind === "agent")
      .map((node) =>
        node.executor
          ? JSON.stringify([node.executor.source, node.executor.id])
          : "default",
      ),
  );
  if (executors.size > 1)
    throw new Error(
      "Shared conversations require the same agent for every task. Choose handoff or isolated context to use different agents.",
    );
}

function parseConditionRule(
  value: Record<string, unknown>,
  label: string,
): WorkflowConditionRule {
  if (
    (value.field !== "output" && value.field !== "exitCode") ||
    !["equals", "notEquals", "contains", "notContains"].includes(
      String(value.operator),
    ) ||
    typeof value.value !== "string" ||
    !value.value.trim() ||
    value.value.length > 1000 ||
    (value.field === "exitCode" &&
      (!/^-?\d+$/.test(value.value.trim()) ||
        !["equals", "notEquals"].includes(String(value.operator))))
  )
    throw new Error(`判断节点 ${label} 的比较规则无效。`);
  return {
    field: value.field as WorkflowConditionRule["field"],
    operator: value.operator as WorkflowConditionRule["operator"],
    value: value.field === "exitCode" ? value.value.trim() : value.value,
  };
}

export function normalizeGraph(raw: unknown): WorkflowGraph {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("工作流内容无效，请重新生成。");
  const input = raw as Record<string, unknown>;
  if (
    !Array.isArray(input.nodes) ||
    input.nodes.length < 2 ||
    input.nodes.length > 31
  )
    throw new Error(
      "A workflow requires one manual trigger and 1 to 30 tasks.",
    );
  if (input.edges !== undefined && !Array.isArray(input.edges))
    throw new Error("工作流连线内容无效。");
  const inlineEdges = input.nodes.flatMap((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const node = value as Record<string, unknown>;
    if (node.dependsOn === undefined) return [];
    if (!Array.isArray(node.dependsOn) || node.dependsOn.length > 30)
      throw new Error("节点依赖内容无效。");
    return node.dependsOn.map((dependency) => {
      if (
        !dependency ||
        typeof dependency !== "object" ||
        Array.isArray(dependency)
      )
        throw new Error("节点依赖内容无效。");
      return { ...(dependency as Record<string, unknown>), target: node.id };
    });
  });
  const edgeInput = [
    ...inlineEdges,
    ...((input.edges as unknown[] | undefined) ?? []),
  ];
  if (edgeInput.length > 100) throw new Error("工作流连线数量超出限制。");
  const ids = new Set<string>();
  const nodes = input.nodes.map((value, index): WorkflowNode => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("节点内容无效。");
    const node = value as Record<string, unknown>;
    const id = typeof node.id === "string" ? node.id.trim() : "";
    const label = typeof node.label === "string" ? node.label.trim() : "";
    const kind =
      node.kind === "trigger" ||
      node.kind === "script" ||
      node.kind === "condition"
        ? node.kind
        : "agent";
    if (
      node.kind !== undefined &&
      !["trigger", "agent", "script", "condition"].includes(String(node.kind))
    )
      throw new Error(`节点 ${index + 1} 的类型无效。`);
    const prompt = typeof node.prompt === "string" ? node.prompt.trim() : "";
    const instructions =
      typeof node.instructions === "string" ? node.instructions.trim() : "";
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id) || ids.has(id))
      throw new Error(`节点 ${index + 1} 的 ID 无效或重复。`);
    if (
      !label ||
      label.length > 120 ||
      (kind === "agent" && !prompt) ||
      prompt.length > 32000 ||
      instructions.length > 16000
    )
      throw new Error(`节点 ${index + 1} 缺少标题或提示词。`);
    let script: WorkflowNode["script"];
    let condition: WorkflowNode["condition"];
    let executor: ConversationExecutorRef | undefined;
    if (kind === "trigger") {
      const trigger = node.trigger as Record<string, unknown> | undefined;
      if (
        !trigger ||
        typeof trigger !== "object" ||
        Array.isArray(trigger) ||
        trigger.type !== "manual"
      )
        throw new Error("Only a manual workflow trigger is available.");
    } else if (node.trigger !== undefined) {
      throw new Error("Only trigger nodes can contain trigger settings.");
    }
    if (node.executor !== undefined) {
      const reference = node.executor as Record<string, unknown>;
      if (
        kind !== "agent" ||
        !reference ||
        typeof reference !== "object" ||
        Array.isArray(reference) ||
        typeof reference.source !== "string" ||
        !reference.source.trim() ||
        reference.source.length > 200 ||
        typeof reference.id !== "string" ||
        !reference.id.trim() ||
        reference.id.length > 200
      )
        throw new Error("Choose an available agent for the agent task.");
      executor = { source: reference.source.trim(), id: reference.id.trim() };
    }
    if (kind === "script") {
      if (
        !node.script ||
        typeof node.script !== "object" ||
        Array.isArray(node.script)
      )
        throw new Error(`脚本节点 ${label} 缺少执行配置。`);
      const value = node.script as Record<string, unknown>;
      const executable =
        typeof value.executable === "string" ? value.executable.trim() : "";
      if (
        !executable ||
        executable.length > 4096 ||
        !Array.isArray(value.args) ||
        value.args.length > 256 ||
        !value.args.every(
          (arg) => typeof arg === "string" && arg.length <= 32768,
        )
      )
        throw new Error(`脚本节点 ${label} 的程序或参数无效。`);
      const timeoutMs =
        value.timeoutMs === undefined ? 300_000 : value.timeoutMs;
      if (
        typeof timeoutMs !== "number" ||
        !Number.isInteger(timeoutMs) ||
        timeoutMs < 1000 ||
        timeoutMs > 1_800_000
      )
        throw new Error(
          `脚本节点 ${label} 的超时时间必须在 1 秒至 30 分钟之间。`,
        );
      if (
        value.continueOnNonZero !== undefined &&
        typeof value.continueOnNonZero !== "boolean"
      )
        throw new Error(`脚本节点 ${label} 的退出码选项无效。`);
      script = {
        executable,
        args: value.args as string[],
        timeoutMs,
        ...(value.continueOnNonZero ? { continueOnNonZero: true } : {}),
      };
    } else if (node.script !== undefined) {
      throw new Error(`节点 ${label} 不能包含脚本配置。`);
    }
    if (kind === "condition") {
      if (
        !node.condition ||
        typeof node.condition !== "object" ||
        Array.isArray(node.condition)
      )
        throw new Error(`判断节点 ${label} 缺少条件。`);
      const value = node.condition as Record<string, unknown>;
      if (Array.isArray(value.cases)) {
        if (value.cases.length < 1 || value.cases.length > 8)
          throw new Error(`判断节点 ${label} 需要 1 至 8 个条件。`);
        const caseIds = new Set<string>();
        condition = {
          cases: value.cases.map((raw): WorkflowConditionCase => {
            if (!raw || typeof raw !== "object" || Array.isArray(raw))
              throw new Error(`判断节点 ${label} 的条件无效。`);
            const entry = raw as Record<string, unknown>;
            const caseId = typeof entry.id === "string" ? entry.id.trim() : "";
            if (
              !/^[a-zA-Z0-9_-]{1,32}$/.test(caseId) ||
              ["else", "true", "false"].includes(caseId) ||
              caseIds.has(caseId)
            )
              throw new Error(`判断节点 ${label} 的条件 ID 无效或重复。`);
            caseIds.add(caseId);
            return { id: caseId, ...parseConditionRule(entry, label) };
          }),
        };
      } else {
        condition = parseConditionRule(value, label);
      }
    } else if (node.condition !== undefined) {
      throw new Error(`节点 ${label} 不能包含判断配置。`);
    }
    ids.add(id);
    const position = node.position as { x?: unknown; y?: unknown } | undefined;
    const effort = node.reasoningEffort;
    if (
      node.cliReasoning !== undefined &&
      (typeof node.cliReasoning !== "string" || node.cliReasoning.length > 100)
    )
      throw new Error(`Node ${label} has an invalid CLI reasoning option.`);
    if (
      effort !== undefined &&
      !WORKFLOW_REASONING_EFFORTS.some((item) => item === effort)
    )
      throw new Error(`节点 ${label} 的思考等级无效。`);
    return {
      id,
      label,
      prompt,
      ...(instructions ? { instructions } : {}),
      kind,
      ...(kind === "trigger" ? { trigger: { type: "manual" as const } } : {}),
      ...(executor ? { executor } : {}),
      ...(script ? { script } : {}),
      ...(condition ? { condition } : {}),
      description:
        typeof node.description === "string"
          ? node.description.trim().slice(0, 500)
          : "",
      ...(typeof node.profileId === "string" && node.profileId.trim()
        ? { profileId: node.profileId.trim() }
        : {}),
      ...(typeof node.model === "string" && node.model.trim()
        ? { model: node.model.trim() }
        : {}),
      ...(effort
        ? { reasoningEffort: effort as ModelSelection["reasoningEffort"] }
        : {}),
      ...(typeof node.cliReasoning === "string"
        ? { cliReasoning: node.cliReasoning }
        : {}),
      position: {
        x:
          typeof position?.x === "number" && Number.isFinite(position.x)
            ? position.x
            : (index % 4) * 350,
        y:
          typeof position?.y === "number" && Number.isFinite(position.y)
            ? position.y
            : Math.floor(index / 4) * 240,
      },
    };
  });
  const edges: WorkflowEdge[] = [];
  const kindById = new Map(nodes.map((node) => [node.id, node.kind]));
  const seenEdges = new Set<string>();
  for (const value of edgeInput) {
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("连线内容无效。");
    const edge = value as Record<string, unknown>;
    const source = typeof edge.source === "string" ? edge.source : "";
    const target = typeof edge.target === "string" ? edge.target : "";
    if (!ids.has(source) || !ids.has(target) || source === target)
      throw new Error("连线指向不存在的节点或节点自身。");
    const key = JSON.stringify([source, target, edge.when]);
    if (seenEdges.has(key)) continue;
    seenEdges.add(key);
    const delayMs = edge.delayMs === undefined ? 0 : edge.delayMs;
    if (
      typeof delayMs !== "number" ||
      !Number.isInteger(delayMs) ||
      delayMs < 0 ||
      delayMs > 31_622_400_000
    )
      throw new Error("连线延时必须在 0 至 366 天之间。");
    const when = edge.when;
    if (kindById.get(source) === "condition") {
      const sourceNode = nodes.find((node) => node.id === source)!;
      const allowed = [
        ...conditionCases(sourceNode.condition).map((item) => item.id),
        conditionElseId(sourceNode.condition),
      ];
      if (typeof when !== "string" || !allowed.includes(when))
        throw new Error("判断节点的连线必须标记为已有条件或 ELSE 分支。");
    } else if (when !== undefined) {
      throw new Error("只有判断节点的连线可以带分支标记。");
    }
    edges.push({ source, target, delayMs, ...(when ? { when } : {}) });
  }
  for (const node of nodes.filter((item) => item.kind === "condition")) {
    const incoming = edges.filter((edge) => edge.target === node.id);
    const outgoing = edges.filter((edge) => edge.source === node.id);
    if (
      incoming.length !== 1 ||
      outgoing.length < 1 ||
      outgoing.length > conditionCases(node.condition).length + 1 ||
      new Set(outgoing.map((edge) => edge.when)).size !== outgoing.length
    )
      throw new Error(
        `判断节点 ${node.label} 需要一个前置节点，以及不重复的条件分支。`,
      );
    if (
      conditionCases(node.condition).some(
        (item) => item.field === "exitCode",
      ) &&
      kindById.get(incoming[0]!.source) !== "script"
    )
      throw new Error(
        `判断节点 ${node.label} 读取退出码时，前置节点必须是脚本。`,
      );
  }
  const graph = {
    title:
      typeof input.title === "string" ? input.title.trim().slice(0, 120) : "",
    nodes,
    edges,
  };
  topologicalOrder(graph);
  const triggers = nodes.filter((node) => node.kind === "trigger");
  if (triggers.length !== 1)
    throw new Error("A workflow requires exactly one manual trigger.");
  const trigger = triggers[0]!;
  if (edges.some((edge) => edge.target === trigger.id))
    throw new Error("The manual trigger cannot have incoming connections.");
  const reachable = new Set([trigger.id]);
  for (const id of topologicalOrder(graph)) {
    if (!reachable.has(id)) continue;
    for (const edge of edges.filter((item) => item.source === id))
      reachable.add(edge.target);
  }
  if (reachable.size !== nodes.length)
    throw new Error("Connect every task to the manual trigger before saving.");
  return graph;
}

/** Deterministic Kahn order; the same order drives execution and canvas layout. */
export function topologicalOrder(graph: WorkflowGraph): string[] {
  const degree = new Map(graph.nodes.map((node) => [node.id, 0]));
  const children = new Map(
    graph.nodes.map((node) => [node.id, [] as string[]]),
  );
  for (const edge of graph.edges) {
    if (!degree.has(edge.source) || !degree.has(edge.target))
      throw new Error("连线引用了不存在的节点。");
    degree.set(edge.target, degree.get(edge.target)! + 1);
    children.get(edge.source)!.push(edge.target);
  }
  const queue = graph.nodes
    .filter((node) => degree.get(node.id) === 0)
    .map((node) => node.id);
  const order: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    order.push(id);
    for (const child of children.get(id)!) {
      const remaining = degree.get(child)! - 1;
      degree.set(child, remaining);
      if (remaining === 0) queue.push(child);
    }
  }
  if (order.length !== graph.nodes.length)
    throw new Error("工作流不能包含循环依赖。");
  return order;
}

export function handoffFrom(text: string): string {
  const match = text.match(/<handoff>([\s\S]*?)<\/handoff>/i);
  if (match?.[1]?.trim()) return match[1].trim();
  return (
    text
      .trim()
      .split(/\n\s*\n/)
      .filter(Boolean)
      .at(-1)
      ?.trim() ?? ""
  );
}

export function evaluateCondition(
  condition: WorkflowConditionRule,
  source: { output?: string; exitCode?: number | null },
): boolean {
  const actual =
    condition.field === "exitCode"
      ? String(source.exitCode ?? "")
      : (source.output ?? "");
  switch (condition.operator) {
    case "equals":
      return actual === condition.value;
    case "notEquals":
      return actual !== condition.value;
    case "contains":
      return actual.includes(condition.value);
    case "notContains":
      return !actual.includes(condition.value);
  }
}

export function selectConditionBranch(
  condition: NonNullable<WorkflowNode["condition"]>,
  source: { output?: string; exitCode?: number | null },
): string {
  for (const item of conditionCases(condition))
    if (evaluateCondition(item, source)) return item.id;
  return conditionElseId(condition);
}

export function buildNodePrompt(
  graph: WorkflowGraph,
  node: WorkflowNode,
  outputs: ReadonlyMap<string, string>,
  contextMode: WorkflowContextMode,
  scriptOutput = "",
): string {
  let prompt = node.prompt.replaceAll("{{SCRIPT_OUTPUT}}", scriptOutput);
  if (node.instructions?.trim())
    prompt += `\n\n## 补充指令\n\n${node.instructions.trim()}`;
  if (
    contextMode !== "handoff" &&
    !graph.edges.some(
      (edge) =>
        edge.target === node.id &&
        graph.nodes.some(
          (source) => source.id === edge.source && source.kind === "script",
        ),
    )
  )
    return prompt;
  const sections = graph.edges
    .filter((edge) => edge.target === node.id)
    .map((edge) => {
      const output = outputs.get(edge.source)?.trim();
      const source = graph.nodes.find((item) => item.id === edge.source);
      if (contextMode !== "handoff" && source?.kind !== "script") return "";
      return output ? `### ${source?.label ?? edge.source}\n\n${output}` : "";
    })
    .filter(Boolean);
  if (sections.length)
    prompt += `\n\n## 前置节点交接\n\n${sections.join("\n\n")}`;
  return prompt;
}
