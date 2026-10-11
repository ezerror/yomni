import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";

const root = await mkdtemp(join(tmpdir(), "modera-trusted-renderer-perf-"));
const now = new Date().toISOString();
const sizes = [1, 100, 300];
await mkdir(join(root, "sessions/conversations"), { recursive: true });
const summaries = [];
for (const count of sizes) {
  const id = randomUUID();
  const calls = Array.from({ length: count }, (_, index) => ({
    id: `todo-${index}`,
    name: "todo_manage",
    input: { action: "get" },
  }));
  const messages = [
    {
      id: "user",
      role: "user",
      content: `Show ${count} tool calls`,
      createdAt: now,
    },
    {
      id: "assistant-tools",
      role: "assistant",
      content: "",
      toolCalls: calls,
      createdAt: now,
    },
    ...calls.map((call, index) => ({
      id: `result-${index}`,
      role: "tool",
      toolCallId: call.id,
      content: JSON.stringify({
        todos: [{ content: `Task ${index}`, status: "completed" }],
      }),
      createdAt: now,
    })),
    {
      id: "assistant-done",
      role: "assistant",
      content: "Finished.",
      createdAt: now,
    },
  ];
  const summary = {
    id,
    projectId: "default",
    title: `Tool benchmark ${count}`,
    updatedAt: now,
  };
  summaries.push(summary);
  await writeFile(
    join(root, "sessions/conversations", `${id}.json`),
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
      MODERA_PLUGINS_DIR: bundledPluginPath(""),
      MODERA_TRUSTED_CORE_PLUGINS_DIR: bundledPluginPath(""),
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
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
  const cdp = await page.context().newCDPSession(page);
  const heap = async () => {
    await cdp.send("HeapProfiler.collectGarbage");
    return (await cdp.send("Runtime.getHeapUsage")).usedSize;
  };
  const show = async (count, selector) => {
    const started = performance.now();
    await page
      .getByRole("button", { name: `Tool benchmark ${count}`, exact: true })
      .click();
    await expect(page.locator(".topbar")).toContainText(
      `Tool benchmark ${count}`,
    );
    const process = page.locator(".process-toggle");
    if ((await process.getAttribute("aria-expanded")) === "false")
      await process.click();
    const group = page.locator(".process-group-toggle").first();
    if ((await group.getAttribute("aria-expanded")) === "false")
      await group.click();
    await expect(page.locator(selector)).toHaveCount(count, { timeout: 20000 });
    await page.evaluate(() => new Promise(requestAnimationFrame));
    return Math.round(performance.now() - started);
  };
  const firstLoadMs = await show(1, ".mu-tool-execution");
  const moduleLoadMs = await page.evaluate(() =>
    Object.fromEntries(
      ["fetch", "ui", "module"].map((phase) => [
        phase,
        Math.round(
          performance
            .getEntriesByName(`modera:trusted-renderer:${phase}`)
            .at(-1)?.duration ?? 0,
        ),
      ]),
    ),
  );
  const coldHundredMs = await show(100, ".mu-tool-execution");
  const warmHundredMs = [];
  for (let repeat = 0; repeat < 3; repeat++) {
    await show(1, ".mu-tool-execution");
    warmHundredMs.push(await show(100, ".mu-tool-execution"));
  }
  const pluginHeapBefore = await heap();
  const threeHundredMs = await show(300, ".mu-tool-execution");
  const moduleLoads = await page.evaluate(
    () => performance.getEntriesByName("modera:trusted-renderer:module").length,
  );
  const pluginHeapAfter = await heap();
  const project = await page.evaluate(() => window.modera.projects.list());
  await page.evaluate(
    (id) => window.modera.plugins.setEnabled("modera.todo", id, false),
    project.activeId,
  );
  await expect(page.locator(".tool-node")).toHaveCount(300);
  const fallbackHundredMs = [];
  for (let repeat = 0; repeat < 3; repeat++) {
    await show(1, ".tool-node");
    fallbackHundredMs.push(await show(100, ".tool-node"));
  }
  const fallbackHeapBefore = await heap();
  const fallbackThreeHundredMs = await show(300, ".tool-node");
  const fallbackHeapAfter = await heap();
  assert.deepEqual(errors, []);
  assert.equal(moduleLoads, 1, "All cards should share one plugin module load");
  assert(Object.values(moduleLoadMs).every((duration) => duration > 0));
  assert(Math.max(...warmHundredMs, threeHundredMs) < 2000);
  assert(pluginHeapAfter - pluginHeapBefore < 50_000_000);
  const metrics = {
    calls: sizes,
    firstLoadMs,
    moduleLoadMs,
    moduleLoads,
    coldHundredMs,
    warmHundredMs,
    threeHundredMs,
    fallbackHundredMs,
    fallbackThreeHundredMs,
    pluginHeapGrowthBytes: pluginHeapAfter - pluginHeapBefore,
    fallbackHeapGrowthBytes: fallbackHeapAfter - fallbackHeapBefore,
  };
  console.log(JSON.stringify(metrics, null, 2));
} finally {
  await app?.close();
  await rm(root, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  });
}
