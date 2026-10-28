import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { readFile, mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";

const root = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const module = require(join(root, "dist/index.cjs"));
const storage = await mkdtemp(join(tmpdir(), "pal-scheduler-ui-"));
const controller = new AbortController(),
  listeners = new Set();
let theme = "light",
  starts = 0,
  opened = "";
const selection = {
  profileId: "fixture",
  model: "Fixture model",
  reasoningEffort: "medium",
};
const context = {
  projectId: "default",
  sessionId: "",
  runId: "ui",
  signal: controller.signal,
};
const changed = () => {
  for (const response of listeners) response.write("data: changed\n\n");
};
const plugin = await module.activate({
  pluginId: "pal.scheduler",
  storagePath: storage,
  signal: controller.signal,
  grantedPermissions: new Set([
    "pal.runs.schedule",
    "pal.runs.observe",
    "pal.storage.read",
    "pal.storage.write",
  ]),
  invalidateUi: changed,
  scopeSignal: () => controller.signal,
  scheduling: {
    options: async () => ({
      projects: [{ id: "default", name: "PAL" }],
      conversations: [],
      models: [
        {
          profileId: "fixture",
          name: "Local",
          models: ["Fixture model"],
          efforts: { "Fixture model": ["low", "medium", "high"] },
        },
      ],
    }),
    target: async (
      projectId,
      sessionId,
      selection,
      authorizationProjectId,
    ) => ({
      projectId,
      sessionId,
      selection,
      ...(projectId === "independent" ? { authorizationProjectId } : {}),
    }),
    prepare: async (target) => ({
      ...target,
      sessionId: target.sessionId || randomUUID(),
    }),
    start: async () => {
      starts++;
      return { runId: randomUUID() };
    },
    capture: async () => ({ projectId: "default", sessionId: "", selection }),
    inspect: async () => ({ busy: false, outcome: "completed" }),
  },
});
const ui = plugin.ui[0],
  request = { id: ui.id, sessionId: "", projectId: "default", locale: "zh-CN" };
const snapshot = async () => ({
  locale: "zh-CN",
  theme: { mode: theme, accent: "#ef6624", colors: {} },
  view: await ui.render(request, context),
});
const driver = await build({
  entryPoints: [join(root, "tests/browser-host.tsx")],
  bundle: true,
  write: false,
  platform: "browser",
  format: "esm",
  external: ["/workbench.js"],
  define: { "process.env.NODE_ENV": '"production"' },
  logLevel: "silent",
});
const server = createServer(async (req, res) => {
  try {
    if (req.url === "/changes") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": ready\n\n");
      listeners.add(res);
      req.on("close", () => listeners.delete(res));
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    if (req.url === "/workbench.js") {
      res.setHeader("content-type", "text/javascript");
      res.end(await readFile(join(root, "dist/ui/main.js")));
      return;
    }
    if (req.url === "/driver.js") {
      res.setHeader("content-type", "text/javascript");
      res.end(driver.outputFiles[0].contents);
      return;
    }
    if (req.url === "/open") {
      opened = body;
      res.end("ok");
      return;
    }
    if (req.url === "/action") {
      await ui.act(JSON.parse(body), context, request);
    }
    if (req.url === "/theme") {
      theme = body;
      changed();
    }
    if (["/snapshot", "/action", "/theme"].includes(req.url)) {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(await snapshot()));
      return;
    }
    res.setHeader("content-type", "text/html;charset=utf-8");
    res.end(
      '<style>html,body,#root{margin:0;height:100%;width:100%;overflow:hidden}</style><div id="root"></div><script type="module" src="/driver.js"></script>',
    );
  } catch (error) {
    res.statusCode = 500;
    res.end(String(error));
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  });
  const page = await browser.newPage({
    viewport: { width: 1180, height: 820 },
    timezoneId: "Asia/Shanghai",
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await expect(
    page.getByRole("heading", { name: "定时任务", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "新建任务", exact: true }).click();
  await page.getByLabel("任务名称", { exact: true }).fill("每日项目回顾");
  await page
    .getByLabel("任务内容", { exact: true })
    .fill("总结项目进展并列出需要处理的问题。");
  await page.getByRole("combobox", { name: "重复", exact: true }).click();
  await page.getByRole("option", { name: "每天", exact: true }).click();
  await page.getByLabel("时间", { exact: true }).fill("09:30");
  await page.getByRole("button", { name: "保存任务", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "查看任务：每日项目回顾" }).click();
  await page
    .locator(".scheduler-detail")
    .getByRole("button", { name: "立即执行", exact: true })
    .click();
  await expect.poll(() => starts, { timeout: 5000 }).toBe(1);
  await expect
    .poll(
      async () => JSON.stringify((await snapshot()).view.data.jobs[0].history),
      { timeout: 5000 },
    )
    .toContain("completed");
  const job = (await snapshot()).view.data.jobs[0];
  assert.equal(job.recurrence.timezone, "Asia/Shanghai");
  await page.getByRole("tab", { name: /执行记录/ }).click();
  await page.getByRole("button", { name: "打开执行对话" }).first().click();
  await expect.poll(() => opened).toBe(job.target.sessionId);
  await page
    .locator(".scheduler-detail")
    .getByRole("button", { name: "暂停计划", exact: true })
    .click();
  await expect(page.locator(".scheduler-detail .scheduler-status")).toHaveText(
    "已暂停",
  );
  await expect(
    page
      .locator(".scheduler-detail")
      .getByRole("button", { name: "恢复计划", exact: true }),
  ).toBeEnabled();
  await mkdir(join(root, "artifacts"), { recursive: true });
  await page.screenshot({
    path: join(root, "artifacts/workbench-light.png"),
    animations: "disabled",
  });
  await page.request.post(`http://127.0.0.1:${server.address().port}/theme`, {
    data: "dark",
  });
  await expect(page.locator(".scheduler-scope").first()).toHaveAttribute(
    "data-theme",
    "dark",
  );
  await page.setViewportSize({ width: 720, height: 820 });
  await page.screenshot({
    path: join(root, "artifacts/workbench-dark.png"),
    animations: "disabled",
  });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS: host workbench, persisted daily schedule, dispatch, completion, pause, navigation, themes and narrow layout.",
  );
} finally {
  await browser?.close();
  controller.abort();
  await module.deactivate?.();
  for (const response of listeners) response.end();
  await new Promise((done) => server.close(done));
  await rm(storage, { recursive: true, force: true });
}
