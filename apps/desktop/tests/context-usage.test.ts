import { expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { ContextUsage } from "../src/renderer/src/features/chat/ContextUsage";
import { contextOccupancy } from "../src/renderer/src/features/chat/context-usage";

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
