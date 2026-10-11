import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
const root = await mkdtemp(join(tmpdir(), "df-timeline-"));
await mkdir(join(root, "sessions/conversations"), { recursive: true });
const now = new Date().toISOString();
const summaries = [];
for (let n = 0; n < 3; n++) {
  const id = randomUUID(),
    messages = [{ id: "u", role: "user", content: "检查项目", createdAt: now }];
  for (let i = 0; i < 80; i++) {
    messages.push({
      id: `a${i}`,
      role: "assistant",
      reasoning: { durationMs: 500, tokens: 42, estimated: false },
      thinking: "检查目录并整理结果。".repeat(30),
      content: "",
      createdAt: now,
      toolCalls: [
        { id: `c${i}`, name: "filesystem_read", input: { path: "." } },
      ],
    });
    messages.push({
      id: `t${i}`,
      role: "tool",
      toolCallId: `c${i}`,
      content: JSON.stringify({
        type: "directory",
        path: ".",
        entries: Array.from({ length: 200 }, (_, j) => ({
          name: `file-${j}.ts`,
          type: "file",
        })),
      }),
      createdAt: now,
    });
  }
  if (n < 2)
    messages.push({
      id: "final",
      role: "assistant",
      content: "## 检查完成\n\n全部文件已归类。",
      createdAt: now,
      metrics: {
        model: "test",
        context: {
          inputTokens: 12000,
          inputBudget: 48000,
          usage: {
            inputTokens: 10000,
            outputTokens: 300,
            cacheReadTokens: 7000,
          },
        },
        durationMs: 1234,
        thinkingDurationMs: 800,
        thinkingTokens: 200,
        thinkingTokensEstimated: true,
        usageSource: "estimate",
        usage: { inputTokens: 1000, outputTokens: 300 },
      },
    });
  const summary = {
    id,
    projectId: "default",
    title: `Long history ${n}`,
    ...(n === 2
      ? {
          run: {
            version: 1,
            runId: "stopped",
            status: "cancelled",
            phase: "tool",
            startedAt: now,
            updatedAt: now,
          },
        }
      : {}),
    updatedAt: now,
  };
  summaries.push(summary);
  await writeFile(
    join(root, "sessions/conversations", id + ".json"),
    JSON.stringify({ ...summary, createdAt: now, messages }),
  );
}
await writeFile(join(root, "sessions/index.json"), JSON.stringify(summaries));
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: root,
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await app.firstWindow(),
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.evaluate(async () => {
    await window.modera.models.saveProfile({
      name: "Fixture",
      protocol: "openai-chat",
      baseUrl: "https://example.test/v1",
      defaultModel: "test",
      models: ["test"],
    });
  });
  await page.reload();
  const timings = [];
  for (let i = 0; i < 8; i++) {
    const title = `Long history ${i % 2}`,
      start = performance.now();
    await page.getByRole("button", { name: title, exact: true }).click();
    await expect(page.locator(".topbar")).toContainText(title);
    await expect(page.locator(".message-content").last()).toContainText(
      "检查完成",
    );
    timings.push(Math.round(performance.now() - start));
    await expect(page.locator(".tool-node-detail")).toHaveCount(0);
    await expect(page.locator(".process-toggle")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  }
  await expect(page.locator(".run-statistics.cumulative")).toContainText(
    "1.2s",
  );
  await expect(page.locator(".context-usage > button")).toContainText("26%");
  await page.locator(".context-usage > button").hover();
  await expect(page.locator(".context-tooltip")).toBeVisible();
  await expect(page.locator(".context-tooltip")).toContainText("70.0%");
  const evidence = resolve("artifacts/s05-performance");
  await mkdir(evidence, { recursive: true });
  await writeFile(
    join(evidence, `switch-${Date.now()}.json`),
    JSON.stringify(
      { calls: 80, entriesPerCall: 200, switchMs: timings, errors },
      null,
      2,
    ),
  );
  await page.screenshot({ path: join(evidence, "collapsed.png") });
  const hint = page.locator(".stat-hint").first();
  await hint.hover();
  expect(
    await hint.evaluate((el) => getComputedStyle(el, "::after").visibility),
  ).toBe("visible");
  await hint.focus();
  expect(
    await hint.evaluate((el) => getComputedStyle(el, "::after").content),
  ).not.toBe('""');
  await expect(page.locator(".process-toggle")).not.toContainText("0分钟");

  await page.locator(".process-toggle").click();
  await expect(page.locator(".process-group-toggle")).toHaveCount(80);
  await expect(page.locator(".tool-node")).toHaveCount(0);
  await page.locator(".process-group-toggle").first().click();
  await expect(page.locator(".tool-node")).toHaveCount(1);
  await expect(
    page.locator(".process-group-body .thinking-toggle"),
  ).toHaveCount(0);
  await expect(page.locator(".process-reasoning-records")).toHaveCount(0);
  await expect(
    page.locator(".process-step > .message-row .thinking-toggle"),
  ).toHaveCount(80);
  await expect(page.locator(".thinking-content")).toHaveCount(0);
  await expect(page.locator(".thinking-meta").first()).toContainText(
    "42 tokens",
  );
  await page.locator(".thinking-toggle").first().click();
  await expect(page.locator(".thinking-content")).toHaveCount(1);
  await page.locator(".thinking-toggle").first().click();
  await expect(page.locator(".process-timeline .run-statistics")).toHaveCount(
    0,
  );
  await expect(page.locator(".run-statistics summary")).toHaveCount(0);
  await expect(page.locator(".tool-node-detail")).toHaveCount(0);
  await page.locator(".tool-node>summary").first().click();
  await expect(page.locator(".tool-node-detail")).toHaveCount(1);
  await expect(page.locator(".directory-list>div")).toHaveCount(200);
  await page.screenshot({ path: join(evidence, "expanded.png") });
  await page
    .getByRole("button", { name: "Long history 2", exact: true })
    .click();
  await expect(page.locator(".process-toggle")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(page.locator(".process-stopped")).toBeVisible();
  await page.screenshot({ path: join(evidence, "stopped.png") });
  expect(errors).toEqual([]);
  expect(Math.max(...timings)).toBeLessThan(1500);
  console.log(
    "PASS: 80 calls × 200 files, lazy details, preserved metrics; switch ms",
    timings,
  );
} finally {
  await app?.close();
  await rm(root, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  });
}
