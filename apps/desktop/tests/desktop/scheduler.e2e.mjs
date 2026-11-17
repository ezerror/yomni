import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, relative, isAbsolute } from "node:path";
import { _electron as electron, expect } from "@playwright/test";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { createTestRenderer } from "./dev-renderer.mjs";

const host = resolve(import.meta.dirname, "../..");
process.chdir(host);
const require = createRequire(join(host, "package.json"));
const data = await mkdtemp(join(tmpdir(), "yomni-builtin-scheduler-desktop-"));
const artifacts = join(host, "artifacts/scheduler");
await mkdir(artifacts, { recursive: true });
const renderer = await createTestRenderer(data);
const bundled = await prepareBundledPlugins([
  "yomni.scheduler",
  "yomni.default-agent",
]);
let requests = 0;
const server = createServer(async (req, res) => {
  for await (const _chunk of req) {
    /* drain local fixture request */
  }
  if (req.url?.endsWith("/chat/completions")) {
    requests++;
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(
      "data: " +
        JSON.stringify({
          choices: [
            { delta: { content: "Scheduler desktop execution completed." } },
          ],
        }) +
        "\n\ndata: [DONE]\n\n",
    );
  } else {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ data: [{ id: "scheduler-test" }] }));
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let app, page;
try {
  app = await electron.launch({
    executablePath: require("electron"),
    cwd: host,
    args: ["--disable-gpu", join(host, "tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      YOMNI_TEST_DATA: data,
      YOMNI_DATA_DIR: data,
      YOMNI_PLUGINS_DIR: bundled,
      YOMNI_TRUSTED_CORE_PLUGINS_DIR: bundled,
      ELECTRON_RENDERER_URL: renderer?.resolvedUrls.local[0] ?? "",
    },
  });
  page = await app.firstWindow();
  await page.waitForFunction(() => !!window.yomni);
  const account = await page.evaluate(() => window.yomni.userAccounts.session());
  if (account.setupRequired)
    await page.evaluate(() =>
      window.yomni.userAccounts.setup({
        username: "scheduler-test",
        displayName: "Scheduler test",
        password: "isolated-scheduler-test-123",
      }),
    );
  await expect
    .poll(
      async () => {
        for (const window of app.windows())
          if (
            await window
              .locator(".workspace")
              .isVisible()
              .catch(() => false)
          ) {
            page = window;
            return true;
          }
        return false;
      },
      { timeout: 30000 },
    )
    .toBe(true);
  page.setDefaultTimeout(15000);
  const status = await page.evaluate(() => window.yomni.plugins.list("default"));
  const schedulers = status.plugins.filter(
    (plugin) => plugin.manifest.id === "yomni.scheduler",
  );
  assert.equal(schedulers.length, 1);
  assert.equal(schedulers[0].origin, "bundled");
  assert.equal(schedulers[0].enabled, true);
  assert.equal(schedulers[0].granted, true);
  assert.equal(
    schedulers[0].state,
    "active",
    JSON.stringify({
      state: schedulers[0].state,
      error: schedulers[0].error,
      effectiveEnabled: schedulers[0].effectiveEnabled,
    }),
  );
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  await page.evaluate(
    (baseUrl) =>
      window.yomni.models.saveProfile({
        name: "Scheduler fixture",
        protocol: "openai-chat",
        baseUrl,
        models: ["scheduler-test"],
        defaultModel: "scheduler-test",
      }),
    baseUrl,
  );
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({
      response: 1,
      checkboxChecked: false,
    });
  });
  const enable = await page.evaluate(async () => {
    const ticket = await window.yomni.plugins.prepareEnable(
      "yomni.default-agent",
      true,
    );
    if (!ticket.ok) return ticket;
    return window.yomni.plugins.setEnabled(
      "yomni.default-agent",
      true,
      ticket.value.token,
    );
  });
  assert(enable.ok, JSON.stringify(enable));
  const open = async () => {
    await page
      .getByRole("navigation", { name: "工作台导航" })
      .getByRole("button", { name: "定时任务", exact: true })
      .click();
    await expect(
      page.locator("[data-host-plugin-panel] .scheduler-page"),
    ).toBeVisible();
  };
  await page.reload();
  await expect(page.locator(".workspace")).toBeVisible();
  await open();
  const capture = async (name) => {
    await page.mouse.move(60, 42);
    await page.waitForTimeout(450);
    await page.screenshot({
      path: join(artifacts, name + ".png"),
      animations: "disabled",
    });
  };
  await expect(page.locator(".yomni-collection-state-fill")).toBeVisible();
  await capture("desktop-empty-light");
  const baseline = await page.locator(".scheduler-page").evaluate((root) => {
    const header = root
      .querySelector(".yomni-management-header h1")
      .getBoundingClientRect();
    const toolbar = root
      .querySelector(".scheduler-toolbar")
      .getBoundingClientRect();
    return Math.abs(header.left - toolbar.left);
  });
  assert(
    baseline <= 1,
    "Header and collection share the public content baseline",
  );
  assert.equal(
    await app.evaluate(
      ({ webContents }) =>
        webContents
          .getAllWebContents()
          .filter((wc) => wc.getURL().startsWith("yomni-plugin-ui://")).length,
    ),
    0,
  );
  await page
    .locator(".yomni-management-header")
    .getByRole("button", { name: "新建任务", exact: true })
    .focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".yomni-dialog-overlay")).toHaveCount(0);
  await page.getByLabel("任务名称", { exact: true }).fill("内置调度验收");
  await page
    .getByLabel("任务内容", { exact: true })
    .fill("Return a short completion message.");
  await capture("desktop-editor");
  await expect(
    page.getByRole("heading", { name: "定时任务", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "保存任务", exact: true })
    .scrollIntoViewIfNeeded();
  await capture("desktop-editor-bottom");
  assert(
    await page
      .getByLabel("任务内容", { exact: true })
      .evaluate((input) => input.clientHeight >= 60),
    "Actual prompt editor remains multiline",
  );
  const formStyle = await page
    .locator(".scheduler-editor")
    .evaluate((dialog) => {
      const button = dialog.querySelector(".yomni-button-primary");
      const probe = document.createElement("span");
      probe.style.color = "var(--yomni-accent)";
      button.append(probe);
      const accent = getComputedStyle(probe).color;
      probe.remove();
      return {
        width: dialog.getBoundingClientRect().width,
        accent,
        button: getComputedStyle(button).backgroundColor,
        font: getComputedStyle(button).fontFamily,
        overflow: dialog.scrollWidth - dialog.clientWidth,
      };
    });
  assert.equal(
    formStyle.button,
    formStyle.accent,
    "Actual dialog keeps the host accent",
  );
  assert(formStyle.width > 600, "Editor uses the full collection width");
  assert(formStyle.overflow <= 1);
  await page.getByRole("switch", { name: "立即执行", exact: true }).click();
  await page.getByRole("button", { name: "保存任务", exact: true }).click();
  await expect(page.locator(".scheduler-editor")).toHaveCount(0);
  const state = async () =>
    page.evaluate(() =>
      window.yomni.plugins.uiRequest({
        id: "yomni.scheduler.workbench",
        projectId: "default",
        sessionId: "",
        locale: "zh-CN",
      }),
    );
  await expect
    .poll(async () => (await state()).data.jobs[0]?.status, { timeout: 30000 })
    .toBe("completed");
  assert.equal(requests, 1);
  const job = (await state()).data.jobs[0];
  assert(job.target.sessionId);
  assert(job.history.some((record) => record.outcome === "completed"));
  await page.getByRole("button", { name: "查看任务：内置调度验收" }).click();
  await page.getByRole("tab", { name: /执行记录/ }).click();
  await page.getByRole("button", { name: "打开执行对话" }).first().click();
  await expect(
    page.getByText("Scheduler desktop execution completed.", { exact: true }),
  ).toBeVisible();
  await open();
  await page.getByRole("button", { name: "查看任务：内置调度验收" }).click();
  await capture("desktop-light");
  await expect(
    page.getByRole("button", { name: "返回任务列表", exact: true }),
  ).toBeHidden();
  const fonts = await page
    .locator(".scheduler-card h2")
    .evaluate((heading) => ({
      actual: getComputedStyle(heading).fontFamily,
      host: getComputedStyle(
        document.querySelector(".workspace"),
      ).getPropertyValue("--yomni-font"),
    }));
  assert(!/Times New Roman|^serif$/i.test(fonts.actual), JSON.stringify(fonts));
  await page.getByRole("button", { name: "任务管理", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "编辑任务" })).toBeVisible();
  await expect
    .poll(() =>
      page.getByRole("menu").evaluate((element) => {
        const popup = element.closest(".yomni-popover-morph");
        return popup ? getComputedStyle(popup).opacity : "1";
      }),
    )
    .toBe("1");
  await capture("desktop-menu");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menuitem", { name: "编辑任务" })).toHaveCount(0);
  await page.getByRole("button", { name: "任务管理", exact: true }).click();
  await page.getByRole("menuitem", { name: "编辑任务", exact: true }).click();
  await expect(page.getByLabel("任务名称", { exact: true })).toHaveValue(
    "内置调度验收",
  );
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await capture("desktop-edit-existing");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await page.evaluate(() =>
    localStorage.setItem("yomni.theme", JSON.stringify({ mode: "dark" })),
  );
  await page.reload();
  await expect(page.locator(".workspace")).toBeVisible();
  await open();
  await expect(page.locator(".scheduler-scope").first()).toHaveAttribute(
    "data-theme",
    "dark",
  );
  assert.equal(
    (await state()).data.jobs.length,
    1,
    "A renderer reload retains the persisted built-in schedule",
  );
  await capture("desktop-dark");
  await page
    .locator(".yomni-management-header")
    .getByRole("button", { name: "新建任务", exact: true })
    .click();
  await capture("desktop-editor-dark");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.locator(".scheduler-editor")).toHaveCount(0);
  await page.getByRole("button", { name: "查看任务：内置调度验收" }).click();
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((window) =>
      window.isVisible(),
    );
    window?.setSize(760, 820);
  });
  await page.waitForFunction(() => innerWidth <= 800);
  await expect(page.locator(".scheduler-cards")).toBeHidden();
  await expect(
    page.getByRole("button", { name: "返回任务列表", exact: true }),
  ).toBeVisible();
  const overflow = await page.locator(".scheduler-page").evaluate((root) => {
    const bounds = root.getBoundingClientRect();
    return [
      ...root.querySelectorAll(
        ".scheduler-card, .scheduler-detail, .scheduler-toolbar",
      ),
    ].some(
      (element) => element.getBoundingClientRect().right > bounds.right + 1,
    );
  });
  assert.equal(
    overflow,
    false,
    "Scheduler content fits the narrow desktop workspace",
  );
  await capture("desktop-dark-narrow");
  await page.getByRole("button", { name: "返回任务列表", exact: true }).click();
  await expect(page.locator(".scheduler-cards")).toBeVisible();
  await capture("desktop-list-dark-narrow");
  await page
    .getByRole("textbox", { name: "搜索任务", exact: true })
    .fill("no matching schedule");
  await expect(page.locator(".yomni-collection-state-fill")).toBeVisible();
  await capture("desktop-filter-empty-dark");
  await page.getByRole("button", { name: "清除筛选", exact: true }).click();
  await page
    .locator(".yomni-management-header")
    .getByRole("button", { name: "新建任务", exact: true })
    .click();
  await capture("desktop-editor-dark-narrow");
  await page
    .getByRole("button", { name: "保存任务", exact: true })
    .scrollIntoViewIfNeeded();
  await capture("desktop-editor-dark-narrow-bottom");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await page.evaluate(() =>
    localStorage.setItem("yomni.theme", JSON.stringify({ mode: "light" })),
  );
  await page.reload();
  await expect(page.locator(".workspace")).toBeVisible();
  await open();
  await capture("desktop-list-light-narrow");
  console.log(
    "PASS: bundled/default/granted scheduler, host DOM mount, actual task run through local model fixture, exact history navigation and persistence across reload.",
  );
} catch (error) {
  await page
    ?.screenshot({ path: join(artifacts, "desktop-failure.png") })
    .catch(() => {});
  throw error;
} finally {
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {});
  await app?.close().catch(() => {});
  await renderer?.close();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  const checked = relative(resolve(tmpdir()), resolve(data));
  if (!checked || checked.startsWith("..") || isAbsolute(checked))
    throw new Error("Unexpected scheduler test directory");
  await rm(data, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  });
}
