import {
  apportionContextTokens,
  type ChatMessage,
  type ContextCategory,
  type ContextBreakdown,
  type PromptDocumentBlock,
  type ToolDefinition,
  type UserImageInputPlan,
} from "@yomni/contracts";
import { estimateContext, estimateTextTokens } from "./context-manager";

/** Count only the prepared request after compaction, prompt edits and injection. */
export function estimateContextBreakdown(
  messages: readonly ChatMessage[],
  tools: readonly ToolDefinition[],
  policyBlocks: readonly PromptDocumentBlock[] = [],
  userImages?: UserImageInputPlan,
): ContextBreakdown {
  const counts = new Map<ContextCategory, number>();
  const add = (category: ContextCategory, tokens: number) =>
    counts.set(category, (counts.get(category) ?? 0) + tokens);
  // estimateContext([], []) includes the empty tool-list envelope once.
  const emptyTools = estimateContext([]);
  messages.forEach((message, index) => {
    const cost = estimateContext([message], [], userImages) - emptyTools;
    if (index === 0 && message.role === "system" && policyBlocks.length) {
      const spans: { block: PromptDocumentBlock; start: number }[] = [];
      for (const block of policyBlocks) {
        if (!block.text.trim()) continue;
        let start = message.content.indexOf(block.text);
        while (
          start >= 0 &&
          spans.some(
            (span) =>
              start < span.start + span.block.text.length &&
              start + block.text.length > span.start,
          )
        )
          start = message.content.indexOf(block.text, start + 1);
        if (start >= 0) spans.push({ block, start });
      }
      spans.sort((a, b) => a.start - b.start);
      const categories: ContextCategory[] = [],
        weights: number[] = [];
      let end = 0,
        remainder = "";
      for (const span of spans) {
        if (span.start < end) continue;
        remainder += message.content.slice(end, span.start);
        categories.push(
          span.block.contextCategory ??
            (span.block.kind === "project" ? "project" : "system"),
        );
        weights.push(estimateTextTokens(span.block.text));
        end = span.start + span.block.text.length;
      }
      remainder += message.content.slice(end);
      categories.push("system");
      weights.push(estimateTextTokens(remainder) + 32);
      apportionContextTokens(weights, cost).forEach((value, i) =>
        add(categories[i]!, value),
      );
    } else {
      const category =
        message.contextCategory ??
        (message.delegationReport
          ? "agents"
          : message.role === "tool"
            ? "tool-results"
            : message.role);
      add(category, cost);
    }
  });
  const toolCost = estimateContext([], tools);
  if (tools.length) {
    const weights = tools.map((tool) =>
      estimateTextTokens(
        JSON.stringify({
          id: tool.id,
          description: tool.description,
          inputSchema: tool.inputSchema,
        }),
      ),
    );
    apportionContextTokens(weights, toolCost).forEach((value, i) =>
      add(tools[i]!.contextCategory ?? "tools", value),
    );
  } else add("other", toolCost);
  return {
    estimatedTokens: [...counts.values()].reduce(
      (sum, value) => sum + value,
      0,
    ),
    parts: [...counts]
      .filter(([, tokens]) => tokens > 0)
      .map(([category, tokens]) => ({ category, tokens })),
  };
}
