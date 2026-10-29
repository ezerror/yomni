import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ConversationSourceBadges } from "../src/renderer/src/features/chat/ConversationSourceBadges";

it("retains executor identity and the task navigation button together", () => {
  for (const [executorName, sourceLabel] of [
    ["Reviewer", "Task step"],
    ["Research team", "工作流节点"],
  ]) {
    const html = renderToStaticMarkup(
      createElement(ConversationSourceBadges, {
        executorName,
        sourceLabel,
        sourceIcon: "workflow",
        openSourceLabel: `Open ${sourceLabel}`,
        onOpenSource: vi.fn(),
      }),
    );
    expect(html).toContain(executorName);
    expect(html).toContain(sourceLabel);
    expect(html.match(/<button\b/g)).toHaveLength(1);
    expect(html).toContain(`aria-label="Open ${sourceLabel}"`);
    expect(html).toContain("mu-button");
  }
});

it("keeps unavailable source navigation static while retaining both display names", () => {
  const html = renderToStaticMarkup(
    createElement(ConversationSourceBadges, {
      executorName: "Reviewer",
      sourceLabel: "Task step",
      openSourceLabel: "Open Task step",
    }),
  );
  expect(html).toContain("Reviewer");
  expect(html).toContain("Task step");
  expect(html).not.toContain("<button");
  expect(html).not.toContain('aria-label="Open Task step"');
});

it("supports executor-only and source-only conversations without empty badges", () => {
  const executor = renderToStaticMarkup(
    createElement(ConversationSourceBadges, {
      executorName: "Reviewer",
      openSourceLabel: "Open task",
    }),
  );
  expect(executor).toContain("Reviewer");
  expect(executor).not.toContain("<button");
  const source = renderToStaticMarkup(
    createElement(ConversationSourceBadges, {
      sourceLabel: "Task step",
      openSourceLabel: "Open task",
      onOpenSource: vi.fn(),
    }),
  );
  expect(source.match(/<button\b/g)).toHaveLength(1);
  expect(source).toContain("Task step");
  expect(
    renderToStaticMarkup(
      createElement(ConversationSourceBadges, { openSourceLabel: "Open task" }),
    ),
  ).toBe("");
});
