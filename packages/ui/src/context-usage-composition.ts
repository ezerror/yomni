import {
  apportionContextTokens,
  type ContextCategory,
} from "@anypal/contracts";
import type { AgentContextMetrics } from "./agent-context-usage.js";
import { contextUsageSummary } from "./context-usage-data.js";
const names: Record<ContextCategory, [string, string]> = {
  system: ["系统提示词", "System instructions"],
  project: ["项目约定与资料", "Project context"],
  tools: ["工具定义", "Tool definitions"],
  agents: ["子智能体", "Subagents"],
  user: ["用户消息", "User messages"],
  assistant: ["助手历史消息", "Assistant history"],
  "tool-results": ["工具结果", "Tool results"],
  injected: ["注入上下文", "Injected context"],
  mcp: ["连接器及 MCP", "Connectors & MCP"],
  skills: ["技能目录与加载内容", "Skills"],
  other: ["其他与格式开销", "Other & framing"],
};
const groupOf: Record<ContextCategory, string> = {
  system: "system",
  project: "system",
  other: "system",
  tools: "tools",
  agents: "tools",
  user: "conversation",
  assistant: "conversation",
  "tool-results": "conversation",
  injected: "conversation",
  mcp: "mcp",
  skills: "skills",
};
export function contextUsageComposition(
  context: AgentContextMetrics,
  locale: "zh" | "en",
) {
  const data = contextUsageSummary(context);
  if (!Array.isArray(context.breakdown?.parts)) return undefined;
  const raw = context.breakdown.parts.filter(
    (part) =>
      Object.hasOwn(names, part.category) &&
      Number.isFinite(part.tokens) &&
      part.tokens >= 0,
  );
  const weights = new Map<ContextCategory, number>();
  for (const part of raw)
    weights.set(part.category, (weights.get(part.category) ?? 0) + part.tokens);
  if (![...weights.values()].some((value) => value > 0) && data.input > 0)
    weights.set("other", 1);
  const entries = [...weights];
  const allocated = apportionContextTokens(
    entries.map(([, tokens]) => tokens),
    data.input,
  );
  const detail: { id: string; group: string; label: string; value: number }[] =
    entries.map(([category], i) => ({
      id: category,
      group: groupOf[category],
      label: names[category][locale === "en" ? 1 : 0],
      value: allocated[i]!,
    }));
  if (data.output > 0)
    detail.push({
      id: "current-output",
      group: "conversation",
      label:
        locale === "en"
          ? "Current output (including reasoning)"
          : "本轮输出（含推理）",
      value: data.output,
    });
  const groups = [
    ["system", "系统提示词", "System instructions"],
    ["tools", "工具及子智能体", "Tools & subagents"],
    ["conversation", "对话消息", "Conversation"],
    ["mcp", "连接器及 MCP", "Connectors & MCP"],
    ["skills", "技能", "Skills"],
  ].map(([id, cn, en]) => ({
    id: id!,
    label: (locale === "en" ? en : cn)!,
    value: detail
      .filter((part) => part.group === id)
      .reduce((sum, part) => sum + part.value, 0),
  }));
  const percentUnits =
    data.budget > 0
      ? apportionContextTokens(
          groups.map((group) => group.value),
          Math.round((data.total / data.budget) * 1000),
        )
      : groups.map(() => 0);
  return {
    groups: groups.map((group, i) => ({
      ...group,
      percent: data.budget > 0 ? percentUnits[i]! / 10 : undefined,
    })),
    detail: detail.filter((part) => part.value > 0),
    percent:
      data.budget > 0
        ? Math.round((data.total / data.budget) * 1000) / 10
        : undefined,
  };
}
