import { hostStyles } from "../../../tools/test-host-styles.mjs";
import assert from "node:assert/strict";
import { EventEmitter, on } from "node:events";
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
const storage = await mkdtemp(join(tmpdir(), "yomni-scheduler-ui-"));
const controller = new AbortController(),
  listeners = new Set();
let theme = "light",
  locale = "zh-CN",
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
const terminal = new EventEmitter();
const scheduling = {
  schedulingOptions: async () => ({
    projects: [{ id: "default", name: "Yomni" }],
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
  scheduledTarget: async (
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
  prepareScheduled: async (target) => ({
    ...target,
    sessionId: target.sessionId || randomUUID(),
  }),
  startScheduledRun: async (target) => {
    starts++;
    const runId = randomUUID();
    terminal.emit(target.sessionId, { runId, status: "completed" });
    return { runId };
  },
  captureScheduledTarget: async () => ({
    projectId: "default",
    sessionId: "",
    selection,
  }),
  inspectScheduledTarget: async () => ({ busy: false, outcome: "completed" }),
};
const cleanup = new Set();
const registerCleanup = (fn) => {
  cleanup.add(fn);
  return () => cleanup.delete(fn);
};
const plugin = await module.activate({
  pluginId: "yomni.scheduler",
  storagePath: storage,
  signal: controller.signal,
  grantedPermissions: new Set([
    "yomni.runs.schedule",
    "yomni.runs.observe",
    "yomni.storage.read",
    "yomni.storage.write",
  ]),
  lifetime: {
    signal: controller.signal,
    revokedSignal: controller.signal,
    defer: registerCleanup,
    finalize: registerCleanup,
  },
  withCallPolicy: (_policy, call) => call(),
  invalidateUi: changed,
  resources: { signal: () => controller.signal },
  services: {
    runScheduling: {
      async call(method, { args }, { signal }) {
        signal?.throwIfAborted();
        assert.ok(Object.hasOwn(scheduling, method), method);
        return scheduling[method](...args);
      },
      async *subscribe(event, { sessionId, signal }) {
        assert.equal(event, "terminal");
        for await (const [result] of on(terminal, sessionId, { signal })) {
          yield result;
        }
      },
    },
  },
});
const ui = plugin.renderers[0],
  request = { id: ui.id, sessionId: "", projectId: "default", locale: "zh-CN" };
const snapshot = async () => ({
  locale,
  theme: { mode: theme, accent: "#ef6624", colors: {} },
  view: await ui.render(request, context),
});
const driver = await build({
  plugins: [hostStyles],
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
      res.write(await readFile(join(root, "dist/ui/main.js")));
      // The desktop now instantiates the frontend factory and mounts its styles.
      res.end(`
        const workbench = createYomniFrontendModule(globalThis);
        for (const css of workbench.__yomniModuleStyles) {
          const style = document.createElement("style");
          style.textContent = css;
          document.head.append(style);
        }
        export default workbench.default;
      `);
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
    if (req.url === "/locale") {
      locale = body;
      request.locale = locale;
      changed();
    }
    if (["/snapshot", "/action", "/theme", "/locale"].includes(req.url)) {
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
  await mkdir(join(root, "artifacts"), { recursive: true });
  const capture = async (name) => {
    // Motion's JS springs are independent of screenshot({ animations: disabled }).
    await expect
      .poll(() =>
        page.evaluate(() => {
          const elements = [
            ...document.querySelectorAll(".yomni-popover-morph, .yomni-dialog"),
          ].filter((element) => element.getBoundingClientRect().width > 0);
          return elements.every(
            (element) => Number(getComputedStyle(element).opacity) >= 0.999,
          );
        }),
      )
      .toBe(true);
    let previous = "",
      stable = 0;
    await expect
      .poll(
        async () => {
          const positions = await page.evaluate(() =>
            [
              ...document.querySelectorAll(
                ".yomni-popover-morph, .yomni-dialog",
              ),
            ]
              .filter((element) => element.getBoundingClientRect().width > 0)
              .map((element) => {
                const rect = element.getBoundingClientRect();
                return [rect.x, rect.y, rect.width, rect.height].map(
                  (value) => Math.round(value * 10) / 10,
                );
              }),
          );
          const current = JSON.stringify(positions);
          stable = current === previous ? stable + 1 : 0;
          previous = current;
          return stable;
        },
        { intervals: [100, 150, 200] },
      )
      .toBeGreaterThanOrEqual(2);
    await page.screenshot({
      path: join(root, `artifacts/${name}.png`),
      animations: "disabled",
    });
  };
  const checkLayout = async () => {
    const layout = await page.evaluate(() => {
      const scope = document.querySelector(".scheduler-scope");
      const panel = document.querySelector(".scheduler-page");
      const dialog = document.querySelector(".yomni-dialog");
      return {
        font: getComputedStyle(scope).fontFamily,
        pageOverflow: panel.scrollWidth - panel.clientWidth,
        dialogOverflow: dialog ? dialog.scrollWidth - dialog.clientWidth : 0,
        documentOverflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    assert.match(layout.font, /Segoe UI/);
    assert.match(
      layout.font,
      /Yomni host fixture/,
      "workbench must inherit host font tokens",
    );
    assert.ok(
      layout.pageOverflow <= 1,
      `workbench overflow: ${layout.pageOverflow}`,
    );
    assert.ok(
      layout.dialogOverflow <= 1,
      `dialog overflow: ${layout.dialogOverflow}`,
    );
    assert.ok(
      layout.documentOverflow <= 1,
      `document overflow: ${layout.documentOverflow}`,
    );
  };
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await expect(
    page.getByRole("heading", { name: "定时任务", exact: true }),
  ).toBeVisible();
  await checkLayout();
  const controls = await page
    .locator(".scheduler-toolbar")
    .evaluate((toolbar) => {
      const search = toolbar
        .querySelector(".yomni-input-shell")
        .getBoundingClientRect();
      const project = toolbar
        .querySelector(".yomni-select-trigger")
        .getBoundingClientRect();
      return {
        search: search.y + search.height / 2,
        project: project.y + project.height / 2,
        searchWidth: search.width,
        distance: project.left - search.right,
      };
    });
  assert.ok(
    Math.abs(controls.search - controls.project) <= 1,
    "search and project filter must share a baseline",
  );
  assert(
    Math.abs(controls.searchWidth - 320) <= 1,
    "Search keeps the connector page width",
  );
  assert(
    controls.distance > 100,
    "Project scope sits at the right of the toolbar",
  );
  await expect(page.locator(".scheduler-task-tabs")).toHaveClass(
    /yomni-tabs-underline/,
  );
  await capture("workbench-empty-light");
  await expect(
    page.locator(".yomni-collection-state-fill .yomni-collection-state-icon"),
  ).toBeVisible();
  const newTask = page
    .locator(".yomni-management-header")
    .getByRole("button", { name: "新建任务", exact: true });
  await newTask.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByLabel("任务名称", { exact: true })).toBeFocused();
  const saveStyle = await page
    .getByRole("button", { name: "保存任务", exact: true })
    .evaluate((button) => {
      const style = getComputedStyle(button);
      const probe = document.createElement("span");
      probe.style.color = "var(--yomni-ink)";
      probe.style.backgroundColor = "var(--yomni-page)";
      button.append(probe);
      const ink = getComputedStyle(probe).color;
      const page = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return {
        color: getComputedStyle(button, "::before").backgroundColor,
        text: style.color,
        ink,
        page,
        radius: style.borderRadius,
        controlRadius: style.getPropertyValue("--yomni-ui-radius").trim(),
      };
    });
  assert.equal(
    saveStyle.color,
    saveStyle.ink,
    "form primary action uses the shared theme ink",
  );
  assert.equal(saveStyle.text, saveStyle.page);
  assert.equal(saveStyle.controlRadius, "8px");
  assert.equal(saveStyle.radius, saveStyle.controlRadius);
  await expect(
    page.locator(".scheduler-editor .yomni-choice-trigger").first(),
  ).toHaveCSS("height", "30px");
  assert(
    await page
      .getByLabel("任务内容", { exact: true })
      .evaluate((input) => input.clientHeight >= 60),
    "prompt keeps a multiline editing area",
  );
  await page.getByLabel("任务名称", { exact: true }).fill("每日项目回顾");
  await page
    .getByLabel("任务内容", { exact: true })
    .fill("总结项目进展并列出需要处理的问题。");
  await page.getByRole("combobox", { name: "重复", exact: true }).click();
  await page.getByRole("option", { name: "每天", exact: true }).click();
  await page.getByLabel("时间", { exact: true }).fill("09:30");
  await page.getByRole("button", { name: "保存任务", exact: true }).click();
  await expect(page.locator(".scheduler-editor")).toHaveCount(0);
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
  await checkLayout();
  await capture("workbench-light");
  await page.getByRole("combobox", { name: "管理范围", exact: true }).click();
  await page.getByRole("option", { name: "当前项目", exact: true }).click();
  await expect(page.getByRole("tab", { name: /^全部/ })).toHaveAccessibleName(
    "全部 0",
  );
  await expect(page.locator(".scheduler-detail")).toHaveCount(0);
  await expect(page.getByText("没有匹配的任务", { exact: true })).toBeVisible();
  await capture("workbench-filter-empty");
  await page
    .locator(".yomni-management-header")
    .getByRole("button", { name: "新建任务", exact: true })
    .click();
  const projectChoice = await page
    .getByRole("combobox", { name: "归属项目", exact: true })
    .evaluate((input) =>
      [input.value, input.placeholder, input.parentElement.textContent].join(
        " ",
      ),
    );
  assert(
    projectChoice.includes("Yomni"),
    "New tasks preselect the project selected in Scope",
  );
  await expect(
    page.getByRole("combobox", { name: "管理范围", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "返回任务列表", exact: true }).click();
  await page.getByRole("button", { name: "清除筛选", exact: true }).click();
  await page.getByRole("button", { name: "查看任务：每日项目回顾" }).click();
  await page.getByRole("button", { name: "任务管理", exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: "编辑任务", exact: true }),
  ).toBeVisible();
  await capture("workbench-menu-light");
  assert.ok(
    (await page
      .locator(".yomni-menu-compact")
      .evaluate((node) => node.getBoundingClientRect().width)) < 184,
    "short action menu uses the compact width",
  );
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("menuitem", { name: "编辑任务", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "任务管理", exact: true }).click();
  await page.getByRole("menuitem", { name: "编辑任务", exact: true }).click();
  await expect(page.getByLabel("任务名称", { exact: true })).toHaveValue(
    "每日项目回顾",
  );
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("button", { name: "新建任务", exact: true }).click();
  await page.getByRole("combobox", { name: "重复", exact: true }).click();
  await page.getByRole("option", { name: "每周", exact: true }).click();
  const repeatBounds = await page
    .getByRole("combobox", { name: "重复", exact: true })
    .evaluate((input) => {
      const rect = input
        .closest(".yomni-choice-trigger")
        .getBoundingClientRect();
      return { y: rect.y, height: rect.height };
    });
  const timeBounds = await page
    .getByLabel("时间", { exact: true })
    .evaluate((input) => {
      const rect = input.closest(".yomni-input-shell").getBoundingClientRect();
      return { y: rect.y, height: rect.height };
    });
  assert(
    Math.abs(repeatBounds.y - timeBounds.y) <= 2,
    "paired fields align even when time has a timezone hint: " +
      JSON.stringify({ repeatBounds, timeBounds }),
  );
  assert(
    Math.abs(repeatBounds.height - timeBounds.height) <= 1,
    "paired form controls use the same compact height",
  );
  const weekdays = page.getByRole("group", { name: "执行星期", exact: true });
  const monday = weekdays.getByRole("button", { name: "一", exact: true });
  const before = await monday.getAttribute("aria-pressed");
  await monday.focus();
  await page.keyboard.press("Enter");
  await expect(monday).toHaveAttribute(
    "aria-pressed",
    before === "true" ? "false" : "true",
  );
  await page.keyboard.press("Space");
  await expect(monday).toHaveAttribute("aria-pressed", before);
  await checkLayout();
  const inputFont = await page
    .getByLabel("任务名称", { exact: true })
    .evaluate((element) => getComputedStyle(element).fontFamily);
  assert.match(
    inputFont,
    /Yomni host fixture/,
    "dialog controls must inherit host font tokens",
  );
  await capture("workbench-form-light");
  await page
    .getByRole("button", { name: "保存任务", exact: true })
    .scrollIntoViewIfNeeded();
  await capture("workbench-form-light-bottom");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.locator(".scheduler-editor")).toHaveCount(0);
  await page.request.post(`http://127.0.0.1:${server.address().port}/theme`, {
    data: "dark",
  });
  await expect(page.locator(".scheduler-scope").first()).toHaveAttribute(
    "data-theme",
    "dark",
  );
  await capture("workbench-dark");
  await page.setViewportSize({ width: 560, height: 820 });
  await expect(page.locator(".scheduler-cards")).toBeHidden();
  await expect(
    page.getByRole("button", { name: "返回任务列表", exact: true }),
  ).toBeVisible();
  await checkLayout();
  await capture("workbench-narrow-dark");
  await page.getByRole("button", { name: "返回任务列表", exact: true }).click();
  await expect(page.locator(".scheduler-cards")).toBeVisible();
  await capture("workbench-narrow-list-dark");
  const taskRow = page.getByRole("button", { name: "查看任务：每日项目回顾" });
  await taskRow.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("button", { name: "返回任务列表", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(taskRow).toBeFocused();
  await page.getByRole("button", { name: "新建任务", exact: true }).click();
  await page.getByRole("combobox", { name: "重复", exact: true }).click();
  await page.getByRole("option", { name: "每周", exact: true }).click();
  await checkLayout();
  await capture("workbench-form-narrow-dark");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.locator(".scheduler-editor")).toHaveCount(0);
  await page.request.post(`http://127.0.0.1:${server.address().port}/locale`, {
    data: "en",
  });
  await expect(
    page.getByRole("heading", { name: "Scheduled tasks", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "View task: 每日项目回顾", exact: true }),
  ).toBeVisible();
  const search = page.getByRole("textbox", {
    name: "Search tasks",
    exact: true,
  });
  await search.fill("no matching fixture task");
  await search.press("Enter");
  await expect(
    page.getByText("No matching tasks", { exact: true }),
  ).toBeVisible();
  await search.fill("");
  await page
    .getByRole("combobox", { name: "Manage scope", exact: true })
    .click();
  await expect(
    page.getByRole("option", { name: "All projects", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("option", { name: "All projects", exact: true })
    .press("Enter");
  await expect(
    page.getByRole("option", { name: "All projects", exact: true }),
  ).toHaveCount(0);
  await checkLayout();
  await capture("workbench-narrow-en");
  await page
    .locator(".yomni-management-header")
    .getByRole("button", { name: "New task", exact: true })
    .click();
  await expect(page.locator(".scheduler-editor")).toBeVisible();
  await checkLayout();
  await capture("workbench-form-narrow-en");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.deepEqual(errors, []);
  console.log(
    "PASS: host workbench, persisted schedule, execution, navigation, font inheritance, menus, weekly form, keyboard controls, themes, English locale and narrow layout.",
  );
} finally {
  await browser?.close();
  controller.abort();
  await module.deactivate?.();
  for (const dispose of cleanup) await dispose();
  for (const response of listeners) response.end();
  await new Promise((done) => server.close(done));
  await rm(storage, { recursive: true, force: true });
}
