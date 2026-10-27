import { expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { ContextUsage } from "../src/renderer/src/features/chat/ContextUsage";
import { contextOccupancy } from "../src/renderer/src/features/chat/context-usage";
import {
  AgentContextWindow,
  contextUsageSummary,
  contextUsageComposition,
} from "@anypal/ui";

const context = {
  inputTokens: 128775,
  inputBudget: 212856,
  outputTokens: 16,
  usage: {
    inputTokens: 62716,
    outputTokens: 16,
    cacheReadTokens: 62592,
    reasoningTokens: 14,
  },
};

it("renders provider occupancy instead of a doubled estimate without counting cache or reasoning twice", async () => {
  expect(contextOccupancy(context)).toEqual({
    input: 62716,
    output: 16,
    total: 62732,
    percent: 29,
    estimated: false,
  });
  const i18n = createInstance();
  await i18n.init({ lng: "zh-CN", resources: {} });
  const html = renderToStaticMarkup(
    createElement(
      I18nextProvider,
      { i18n },
      createElement(ContextUsage, { context }),
    ),
  );
  expect(html).toContain("29%");
  expect(html).toContain("62.7K");
  expect(html).not.toContain("128.8K");
  expect(html).not.toContain("上下文估算");
});

it("uses a marked estimate for a new request until that request returns usage, including zero provider input", () => {
  expect(
    contextOccupancy({ inputTokens: 100, inputBudget: 1000, outputTokens: 5 }),
  ).toMatchObject({ total: 105, estimated: true, percent: 11 });
  expect(
    contextOccupancy({
      ...context,
      usage: { inputTokens: 0, outputTokens: 0 },
    }),
  ).toMatchObject({ total: 0, estimated: false, percent: 0 });
});

it("partitions provider input without double counting cache and preserves overflow", () => {
  const summary = contextUsageSummary(context);
  expect(summary).toMatchObject({
    input: 62716,
    output: 16,
    total: 62732,
    cache: 62592,
    remaining: 150124,
    estimated: false,
  });
  expect(
    (summary.cache ?? 0) +
      (summary.input - (summary.cache ?? 0)) +
      summary.output,
  ).toBe(summary.total);
  expect(
    contextUsageSummary({
      inputTokens: 120,
      inputBudget: 100,
      outputTokens: 20,
    }),
  ).toMatchObject({ percent: 140, remaining: 0, overBudget: 40 });
});

it("distinguishes absent cache metrics and budgets from zero usage", () => {
  expect(
    contextUsageSummary({ inputTokens: 100, inputBudget: 0 }),
  ).toMatchObject({ cache: undefined, budget: 0, percent: 0, estimated: true });
  expect(
    contextUsageSummary({
      inputTokens: 100,
      inputBudget: 1000,
      usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 8 },
    }),
  ).toMatchObject({ total: 0, cache: 0, percent: 0, estimated: false });
  expect(
    contextUsageSummary({
      inputTokens: NaN,
      inputBudget: Infinity,
      outputTokens: -10,
    }),
  ).toMatchObject({ total: 0, budget: 0 });
});

it("renders honest categories, real budget boundary and live compaction state", () => {
  const html = renderToStaticMarkup(
    createElement(AgentContextWindow, {
      context,
      model: "test-model",
      compacting: true,
    }),
  );
  expect(html).toContain("缓存输入");
  expect(html).toContain("其他输入");
  expect(html).toContain("本轮输出");
  expect(html).toContain("有效预算上限");
  expect(html).toContain("正在压缩上下文");
  expect(html).toContain("test-model");
  expect(html).not.toContain("系统提示");
  expect(html).not.toContain("compacts at 80%");
  expect(html).toContain('aria-valuenow="29"');
});

it("calibrates source shares to provider input and closes displayed percentages to total usage", () => {
  const composed = {
    ...context,
    breakdown: {
      estimatedTokens: 10000,
      parts: [
        { category: "system" as const, tokens: 1000 },
        { category: "tools" as const, tokens: 2000 },
        { category: "user" as const, tokens: 5000 },
        { category: "mcp" as const, tokens: 1000 },
        { category: "skills" as const, tokens: 1000 },
      ],
    },
  };
  const result = contextUsageComposition(composed, "zh")!;
  expect(result.groups.reduce((sum, p) => sum + p.value, 0)).toBe(62732);
  expect(result.detail.reduce((sum, p) => sum + p.value, 0)).toBe(62732);
  expect(
    Math.round(
      result.groups.reduce((sum, p) => sum + (p.percent ?? 0), 0) * 10,
    ),
  ).toBe(Math.round(result.percent! * 10));
  expect(result.detail.find((p) => p.id === "current-output")!.value).toBe(16);
  const html = renderToStaticMarkup(
    createElement(AgentContextWindow, { context: composed }),
  );
  expect(html).toContain("上下文来源占比");
  expect(html).toContain("工具及子智能体");
  expect(html).toContain("分类为估算");
  expect(html).toContain("连接器及 MCP");
});

it("falls back honestly for legacy/external requests and zero provider input", () => {
  expect(contextUsageComposition(context, "en")).toBeUndefined();
  const summary = contextUsageComposition(
    {
      ...context,
      usage: { inputTokens: 0, outputTokens: 0 },
      breakdown: {
        estimatedTokens: 100,
        parts: [{ category: "skills", tokens: 100 }],
      },
    },
    "en",
  )!;
  expect(summary.groups.every((p) => p.value === 0 && p.percent === 0)).toBe(
    true,
  );
});
