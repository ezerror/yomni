import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
const data = await mkdtemp(join(tmpdir(), "yomni-long-chat-"));
await mkdir(join(data, "sessions/conversations"), { recursive: true });
const now = new Date().toISOString(),
  id = randomUUID();
const messages = Array.from({ length: 160 }, (_, index) => [
  {
    id: `u-${index}`,
    role: "user",
    content: `Question ${index}`,
    createdAt: now,
  },
  {
    id: `a-${index}`,
    role: "assistant",
    content: `Checking ${index}`,
    phase: "commentary",
    createdAt: now,
    toolCalls: [{ id: `c-${index}`, name: "read", input: { path: "fixture" } }],
  },
  {
    id: `t-${index}`,
    role: "tool",
    toolCallId: `c-${index}`,
    content: "Fixture result",
    createdAt: now,
  },
  {
    id: `f-${index}`,
    role: "assistant",
    phase: "final_answer",
    content:
      `### Answer ${index}\n\nA paragraph with **formatted text** and useful details.\n\n`.repeat(
        12,
      ) + "| Name | Value |\n| --- | --- |\n| Fixture | Passed |",
    createdAt: now,
  },
]).flat();
const summary = {
  id,
  projectId: "default",
  title: "Long chat performance",
  updatedAt: now,
};
await writeFile(join(data, "sessions/index.json"), JSON.stringify([summary]));
await writeFile(
  join(data, "sessions/conversations", `${id}.json`),
  JSON.stringify({ ...summary, createdAt: now, messages }),
);
const toolsId = randomUUID();
const toolSummary = {
  id: toolsId,
  projectId: "default",
  title: "Many tool calls",
  updatedAt: now,
};
const calls = Array.from({ length: 240 }, (_, index) => ({
  id: `many-${index}`,
  name: "read",
  title: `Tool ${index}`,
  input: { path: `file-${index}.txt` },
}));
await writeFile(
  join(data, "sessions/conversations", `${toolsId}.json`),
  JSON.stringify({
    ...toolSummary,
    createdAt: now,
    messages: [
      {
        id: "many-user",
        role: "user",
        content: "Read many files",
        createdAt: now,
      },
      {
        id: "many-assistant",
        role: "assistant",
        content: "",
        createdAt: now,
        toolCalls: calls,
      },
      ...calls.map((call, index) => ({
        id: `many-result-${index}`,
        role: "tool",
        toolCallId: call.id,
        content: "Read file",
        createdAt: now,
      })),
      {
        id: "many-final",
        role: "assistant",
        content: "Finished all files",
        phase: "final_answer",
        createdAt: now,
      },
    ],
  }),
);
let app;
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      YOMNI_TEST_DATA: data,
      YOMNI_DATA_DIR: data,
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page
    .locator("button.conversation")
    .filter({ hasText: summary.title })
    .click();
  await expect(page.locator(".conversation-turn")).toHaveCount(160);
  const viewport = page.locator(".yomni-message-scroller-viewport").first();
  await expect
    .poll(() => page.locator(".virtual-turn-body .process-turn").count())
    .toBeLessThan(20);
  await viewport.evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect(page.locator('[data-message-id="f-0"]')).toBeVisible();
  await page
    .locator(".conversation-turn")
    .first()
    .locator(".yomni-agent-activity-toggle")
    .click();
  await expect(
    page
      .locator(".conversation-turn")
      .first()
      .locator(".yomni-agent-activity-toggle"),
  ).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".conversation-turn").first()).toContainText(
    "Checking 0",
  );
  const frames = await viewport.evaluate(async (element) => {
    const intervals = [];
    let last = performance.now();
    for (let i = 0; i < 60; i++) {
      element.scrollTop += 90;
      await new Promise(requestAnimationFrame);
      const now = performance.now();
      intervals.push(now - last);
      last = now;
    }
    return intervals;
  });
  await expect(
    page
      .locator(".conversation-turn")
      .first()
      .locator(".yomni-agent-activity-toggle"),
  ).toHaveAttribute("aria-expanded", "true");
  await viewport.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(page.locator('[data-message-id="f-159"]')).toBeVisible();
  await expect
    .poll(() => page.locator(".virtual-turn-body .process-turn").count())
    .toBeLessThan(25);
  const mountedBodies = await page
    .locator(".virtual-turn-body .process-turn")
    .count();
  await page
    .locator("button.conversation")
    .filter({ hasText: toolSummary.title })
    .click();
  await page.locator(".yomni-agent-activity-toggle").click();
  await expect(page.locator(".yomni-tool-execution").first()).toBeVisible();
  await expect
    .poll(() => page.locator(".yomni-tool-execution").count())
    .toBeLessThan(100);
  const activity = page.locator(".yomni-agent-activity-viewport");
  await expect
    .poll(async () => {
      await activity.evaluate((element) => {
        const target =
          element.scrollHeight > element.clientHeight + 1
            ? element
            : element.closest(".yomni-message-scroller-viewport");
        target.scrollTop = target.scrollHeight;
      });
      return page
        .locator(".yomni-tool-execution")
        .filter({ hasText: "file-239.txt" })
        .count();
    })
    .toBe(1);
  await expect(
    page.locator(".yomni-tool-execution").filter({ hasText: "file-239.txt" }),
  ).toBeVisible();
  await expect
    .poll(() => page.locator(".yomni-tool-execution").count())
    .toBeLessThan(100);
  const mountedTools = await page.locator(".yomni-tool-execution").count();
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      turns: 160,
      mountedBodies,
      mountedTools,
      scrollFrameP95Ms: [...frames].sort((a, b) => a - b)[
        Math.floor(frames.length * 0.95)
      ],
      data,
    }),
  );
} finally {
  await app?.close();
}
