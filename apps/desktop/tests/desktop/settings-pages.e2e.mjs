import { _electron as electron, expect } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { localAuthFixture } from "./local-auth-fixture.mjs";
import {
  workbenchPage,
  prepareAccount,
  nativeContributionCall,
} from "./native-services.mjs";
import {
  resizeNativeWorkbench,
  expectNativeWorkbenchViewport,
} from "./native-window.mjs";

const root = resolve(fileURLToPath(new URL("../../../..", import.meta.url)));
const host = join(root, "apps/desktop");
const atlas = process.argv.includes("--atlas");
const interactionsOnly = process.argv.includes("--interactions-only");
const appearanceOnly = process.argv.includes("--appearance-only");
const output = join(host, "artifacts/desktop", `settings-pages-${Date.now()}`);
const profile = join(output, "profile");
await mkdir(profile, { recursive: true });
const auth = await localAuthFixture();
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].config = auth.config;
config.profiles.default.plugins["yomni.computer-use"].enabled = true;
const configFile = join(output, "fixture.yml");
await writeFile(configFile, stringify(config));
const lock = JSON.parse(
  await readFile(join(host, "plugin-packages/lock.json"), "utf8"),
);
const pages = [];
for (const entry of lock.plugins) {
  const manifest = JSON.parse(
    await readFile(
      join(root, entry.source.directory, "yomni-manifest.json"),
      "utf8",
    ),
  );
  if (manifest.settings) pages.push({ id: entry.id, ...manifest.settings });
}
const plugins =
  process.env.YOMNI_TEST_BUNDLED_PLUGINS || (await prepareBundledPlugins());
const env = {
  ...process.env,
  YOMNI_TEST_DATA: profile,
  YOMNI_DATA_DIR: profile,
  YOMNI_DEFAULT_CONFIG: configFile,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
for (const key of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_CONFIG",
  "YOMNI_DEV_BRIDGE_DIR",
])
  delete env[key];
const report = {
  output,
  labels: [],
  captures: [],
  checks: [],
  failures: [],
  errors: [],
};
let app, page;
const check = (name) => {
  report.checks.push(name);
  console.log("PASS", name);
};
async function target(label) {
  if (
    !pages.some((p) => [p.title, p.locales?.["zh-CN"]?.title].includes(label))
  )
    return { page };
  let active;
  await expect
    .poll(
      async () => {
        const views = await app.evaluate(async ({ BrowserWindow }) => {
          const visible = BrowserWindow.getAllWindows()
            .flatMap((w) =>
              w.contentView.children.map((view) => ({
                url: view.webContents?.getURL(),
                id: view.webContents?.id,
                visible: view.getVisible?.(),
                bounds: view.getBounds(),
              })),
            )
            .filter(
              (v) =>
                v.visible &&
                v.bounds.width > 0 &&
                v.url?.startsWith("yomni-plugin-ui:"),
            );
          // Reopening settings retains hidden documents with the same URL.
          // Match the visible native WebContents rather than its URL alone.
          for (const view of visible) {
            const wc = BrowserWindow.getAllWindows()
              .flatMap((w) => w.contentView.children)
              .find((v) => v.webContents?.id === view.id)?.webContents;
            await wc?.executeJavaScript(
              `globalThis.__yomniSettingsAcceptanceView = ${view.id}`,
            );
          }
          return visible;
        });
        const candidates = [];
        for (const view of views) {
          for (const candidate of app
            .context()
            .pages()
            .filter((p) => p.url() === view.url)) {
            const id = await candidate
              .evaluate(() => globalThis.__yomniSettingsAcceptanceView)
              .catch(() => null);
            if (id === view.id)
              candidates.push({ page: candidate, bounds: view.bounds });
          }
        }
        active = undefined;
        for (const candidate of candidates) {
          const heading = await candidate.page
            .locator(".yomni-settings-heading h1,.yomni-record-editor-title h1")
            .first()
            .textContent({ timeout: 500 })
            .catch(() => "");
          if (heading?.toLowerCase().includes(label.toLowerCase())) {
            active = candidate;
            break;
          }
        }
        return !!active;
      },
      { timeout: 30000 },
    )
    .toBe(true);
  await expect(active.page.locator(".yomni-settings-page").first()).toBeVisible(
    { timeout: 20000 },
  );
  return active;
}
async function select(label) {
  const drawer = page.locator(".atlas-nav-trigger");
  if (await drawer.isVisible()) {
    await drawer.click();
    await page
      .locator(".atlas-navigation-drawer")
      .getByRole("button", { name: label, exact: true })
      .click();
    await expect(page.locator(".atlas-navigation-drawer")).toBeHidden();
  } else if (
    await page.locator(".yomni-settings-compact-navigation").isVisible()
  ) {
    await page
      .locator(".yomni-settings-compact-navigation")
      .getByRole("combobox")
      .click();
    await page.getByRole("option", { name: label, exact: true }).click();
  } else
    await page
      .locator(".settings-nav")
      .getByRole("button", { name: label, exact: true })
      .click();
  await page.waitForTimeout(450);
  return target(label);
}
async function capture(label, mode, surface) {
  const current = surface ?? (await target(label));
  await page.mouse.move(1, 1);
  await current.page.waitForTimeout(600);
  const name = `${String(report.captures.length + 1).padStart(3, "0")}-${mode}`;
  const hostPath = join(output, name + "-host.png");
  await page.screenshot({ path: hostPath, animations: "disabled" });
  const path =
    current.page === page ? hostPath : join(output, name + "-content.png");
  if (current.page !== page)
    await current.page.screenshot({ path, animations: "disabled" });
  const stats = await current.page
    .locator(current.page === page ? ".settings-content" : "body")
    .evaluate((el) => {
      const all = (root) =>
        [...root.querySelectorAll("*")].flatMap((n) => [
          n,
          ...(n.shadowRoot ? all(n.shadowRoot) : []),
        ]);
      const nodes = all(el);
      const visible = (node) => {
        const r = node.getBoundingClientRect();
        return (
          r.width > 0 &&
          r.height > 0 &&
          getComputedStyle(node).visibility !== "hidden"
        );
      };
      const detail = (node) => {
        const r = node.getBoundingClientRect(),
          s = getComputedStyle(node);
        return {
          text: node.textContent.trim().slice(0, 80),
          x: r.x,
          y: r.y,
          width: r.width,
          font: s.fontSize,
          padding: s.padding,
        };
      };
      const column = nodes.find(
        (n) => n.matches(".yomni-settings-page") && visible(n),
      );
      return {
        viewport: [innerWidth, innerHeight],
        column: column && detail(column),
        headings: nodes
          .filter(
            (n) =>
              visible(n) &&
              n.matches(
                ".yomni-settings-heading h1,.yomni-record-editor-title h1",
              ),
          )
          .map(detail),
        overflow: nodes
          .filter(
            (n) =>
              visible(n) &&
              n.matches(
                ".yomni-settings-page,.plugin-settings-header,.yomni-form-item,.yomni-record-editor-body",
              ) &&
              n.scrollWidth > n.clientWidth + 2,
          )
          .map((n) => ({
            class: n.className,
            width: n.clientWidth,
            content: n.scrollWidth,
            text: n.textContent.slice(0, 120),
          })),
        clippedPreviews: nodes
          .filter(
            (n) =>
              visible(n) &&
              n.matches(".welcome-background-option") &&
              n.scrollHeight > n.clientHeight + 2,
          )
          .map(detail),
        text: el.innerText?.slice(0, 3500),
      };
    });
  report.captures.push({
    label,
    mode,
    path,
    hostPath,
    bounds: current.bounds,
    ...stats,
  });
  await writeFile(join(output, "report.json"), JSON.stringify(report, null, 2));
  expect(stats.headings.length, `${label}: one page heading`).toBe(1);
  const narrow = stats.viewport[0] <= 700;
  const inset = narrow
    ? 20
    : Math.min(72, Math.max(24, stats.viewport[0] * 0.04));
  const maxWidth = 980 + 2 * inset;
  expect(stats.headings[0].font, label).toBe(narrow ? "22px" : "25px");
  if (/^(page|modal)-(light|dark)-/.test(mode)) {
    const workspace = await page.locator(".settings-content").boundingBox();
    const left = (current.bounds?.x ?? 0) + stats.column.x - workspace.x;
    const right = workspace.width - left - stats.column.width;
    // Native plugin bounds are rounded to device-independent pixels.
    expect(Math.abs(left - right), label).toBeLessThanOrEqual(2);
    expect(stats.column.width, label).toBeLessThanOrEqual(maxWidth + 0.1);
    expect(stats.column.width, label).toBeGreaterThanOrEqual(
      Math.min(workspace.width - 12, maxWidth - 0.1),
    );
    expect(
      Math.abs(stats.headings[0].x - stats.column.x - inset),
      label,
    ).toBeLessThanOrEqual(1);
  }
  expect(stats.overflow, label).toEqual([]);
  expect(
    stats.clippedPreviews,
    `${label}: background previews fit their tiles`,
  ).toEqual([]);
  console.log("CAPTURE", label, mode);
  return current;
}
async function open(presentation) {
  // Close the previous dialog through the shell before reloading the fixture.
  // This also releases any active native plugin view at the old dialog bounds.
  const dialog = page.locator(".settings-dialog");
  if (await dialog.isVisible()) {
    await dialog.locator(".yomni-dialog-close").click();
    await expect(dialog).toBeHidden();
  }
  await page.evaluate(
    (value) => localStorage.setItem("yomni.settingsPresentation", value),
    presentation,
  );
  await page.reload();
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("yomni.open-settings")),
  );
  await expect(page.locator(".desktop-settings-ui").first()).toBeVisible({
    timeout: 30000,
  });
  await page.waitForTimeout(700);
}
async function attempt(name, run) {
  try {
    await run();
  } catch (cause) {
    report.failures.push({ name, error: String(cause.stack || cause) });
    console.error("FAIL", name, String(cause));
  }
}
try {
  app = await electron.launch({
    args: [join(host, "tests/desktop/bootstrap.mjs")],
    cwd: host,
    env,
    timeout: 60000,
  });
  page = await workbenchPage(app);
  page.on("pageerror", (error) => report.errors.push(error.message));
  app
    .context()
    .on("page", (guest) =>
      guest.on("pageerror", (error) => report.errors.push(error.message)),
    );
  await prepareAccount(page, auth.credentials);
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  await page.reload();
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  const call = (alias, method, input = {}) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  await call("modelOperations", "save", {
    name: "OpenAI",
    providerId: "openai",
    protocol: "openai-chat",
    baseUrl: "http://127.0.0.1:1/v1",
    models: ["gpt-5-mini"],
    defaultModel: "gpt-5-mini",
  });
  await resizeNativeWorkbench(app, page, 1320, 900);
  await open("page");
  const expectedPages = [
    "常规",
    "外观与动效",
    "通知",
    "网络",
    "存储",
    "日志与诊断",
    "模型与账户",
    "执行引擎",
    "插件",
    "连接器",
    "远程连接",
    ...pages.map((p) => p.locales?.["zh-CN"]?.title ?? p.title),
  ];
  const items = page.locator(".settings-nav .yomni-animated-sidebar-item");
  await expect
    .poll(
      async () => (await items.allTextContents()).map((s) => s.trim()).sort(),
      { timeout: 15000 },
    )
    .toEqual([...expectedPages].sort());
  report.labels = (
    await page
      .locator(".settings-nav .yomni-animated-sidebar-item")
      .allTextContents()
  ).map((s) => s.trim());
  expect(new Set(report.labels).size).toBe(expectedPages.length);
  expect(report.labels).not.toContain("个人账户");
  for (const [presentation, theme, width, height] of [
    ...(atlas
      ? [
          ["page", "dark", 1440, 940],
          ["page", "light", 876, 792],
        ]
      : []),
    ["page", "light", 1320, 900],
    ["modal", "light", 1320, 900],
    ["page", "dark", 920, 760],
    ["modal", "dark", 680, 720],
  ].filter(() => !interactionsOnly)) {
    await call("appearance", "setMode", { mode: theme });
    await resizeNativeWorkbench(app, page, width, height);
    await open(presentation);
    for (const label of appearanceOnly ? ["外观与动效"] : report.labels)
      await attempt(`${presentation}-${theme}-${label}`, async () => {
        const surface = await select(label);
        await capture(label, `${presentation}-${theme}-${width}`, surface);
      });
    check(
      `${presentation}/${theme}/${width}: ${appearanceOnly ? "appearance" : "all navigation entries"} opened and captured`,
    );
  }
  await call("appearance", "setMode", { mode: "light" });
  await resizeNativeWorkbench(app, page, 1320, 900);
  await open("modal");
  if (!appearanceOnly) {
    if (atlas) {
      await attempt("catalog covers and rows", async () => {
        const s = await select("插件");
        const grid = page.locator(".market-catalog-grid").first();
        const covers = grid.locator(".yomni-catalog-card-cover");
        await expect(covers.first()).toBeVisible();
        expect(
          await covers
            .first()
            .evaluate((n) => n.getBoundingClientRect().height),
        ).toBeGreaterThan(50);
        await capture("插件", "installed-covers", s);
        await page
          .getByRole("button", { name: "列表视图", exact: true })
          .click();
        await expect(grid.locator('[data-layout="row"]').first()).toBeVisible();
        await expect(covers).toHaveCount(0);
        await capture("插件", "installed-list", s);
        await page
          .getByRole("button", { name: "网格视图", exact: true })
          .click();
        await expect(covers.first()).toBeVisible();
      });
      await attempt("notification preferences", async () => {
        const s = await select("通知");
        const approval = page.getByRole("switch", {
          name: "需要批准",
          exact: true,
        });
        await approval.click();
        await expect(approval).toHaveAttribute("aria-checked", "false");
        await page.getByRole("button", { name: "预览提醒 · 需要批准" }).click();
        await expect(page.locator(".atlas-notice")).toContainText("需要批准");
        const quiet = page.getByRole("switch", { name: "免打扰", exact: true });
        await quiet.click();
        const end = page.getByRole("combobox", { name: "结束时间" });
        await end.click();
        await page.getByRole("option", { name: "1 小时后" }).click();
        await expect(end).not.toContainText("手动结束");
        await capture("通知", "events", s);
        await select("常规");
        await select("通知");
        await expect(approval).toHaveAttribute("aria-checked", "false");
        await expect(quiet).toHaveAttribute("aria-checked", "true");
        await quiet.click();
        await expect(end).toBeHidden();
        await approval.click();
        await expect(approval).toHaveAttribute("aria-checked", "true");
      });
      await attempt("connector pins", async () => {
        const s = await select("连接器");
        await page.getByRole("tab", { name: /连接器目录/ }).click();
        await page
          .locator(".connector-settings .yomni-catalog-card-open")
          .filter({ hasText: "Notion" })
          .first()
          .click();
        const pin = page.getByRole("switch", { name: "固定到输入框" });
        await expect(pin).toBeVisible();
        if (await pin.isChecked()) await pin.click();
        await pin.click();
        await expect(pin).toBeChecked();
        await capture("连接器", "connector-pin", s);
        await page
          .locator(".settings-dialog .yomni-dialog-close")
          .first()
          .click();
        const shortcut = page
          .locator(".composer .yomni-workspace-shortcuts")
          .getByRole("button", { name: "Notion", exact: true });
        try {
          await expect(shortcut).toBeVisible();
          await page.reload();
          await expect(shortcut).toBeVisible({ timeout: 30000 });
          await page.waitForTimeout(500);
          await page.screenshot({
            path: join(output, "pinned-after-reload.png"),
            animations: "disabled",
          });
          await shortcut.click();
          await expect(page.locator(".composer-connector-dialog")).toBeVisible();
          await page.keyboard.press("Escape");
        } finally {
          await open("modal");
        }
      });
      await attempt("input preferences", async () => {
        const s = await select("常规");
        await page.getByRole("button", { name: "快捷键", exact: true }).click();
        const dialog = page.locator(".atlas-input-dialog");
        const row = dialog.getByRole("button", { name: "新对话", exact: true });
        await row.click();
        await row.press("Control+j");
        await expect(row).toHaveText("Ctrl + J");
        await capture("常规", "shortcuts", s);
        await dialog.getByRole("button", { name: "恢复默认" }).click();
        await expect(row).toHaveText("Ctrl + N");
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
        await page
          .getByRole("button", { name: "会话与输入", exact: true })
          .click();
        for (const name of ["显示工具调用", "保留未发送草稿"]) {
          const flag = dialog.getByRole("switch", { name });
          await flag.click();
          await expect(flag).not.toBeChecked();
          await flag.click();
          await expect(flag).toBeChecked();
        }
        const voice = dialog.getByRole("switch", { name: "显示语音输入" });
        await voice.click();
        await expect(voice).toHaveAttribute("aria-checked", "false");
        await capture("常规", "composer", s);
        await voice.click();
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
      });
      await attempt("usage keyboard inspection", async () => {
        const s = await select("用量统计");
        const chart = s.page.locator(".atlas-chart");
        await s.page.getByRole("button", { name: /运行时长/ }).click();
        await expect(chart).toHaveAttribute("aria-label", "运行时长");
        await chart.press("Home");
        await expect(chart).toHaveAttribute("aria-valuenow", "1");
        await chart.press("ArrowRight");
        await expect(chart).toHaveAttribute("aria-valuenow", "2");
        await chart.press("Enter");
        const dialog = s.page.getByRole("dialog").last();
        await expect(dialog).toBeVisible();
        await capture("用量统计", "daily-detail", s);
        await s.page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
      });
      await attempt("terminal font preview", async () => {
        const s = await select("终端设置");
        const font = s.page.getByRole("spinbutton", { name: "字号" });
        const initial = await font.inputValue();
        await s.page.getByRole("button", { name: "增加字号" }).click();
        await expect(font).toHaveValue(String(Number(initial) + 1));
        await s.page.getByRole("button", { name: "减少字号" }).click();
        await expect(font).toHaveValue(initial);
      });
      await attempt("settings presentation round trip", async () => {
        await select("常规");
        await page.getByRole("button", { name: "展开为页面" }).click();
        await expect(page.locator(".settings-dialog")).toBeHidden();
        await page.getByRole("button", { name: "切换为弹窗" }).click();
        await expect(page.locator(".settings-dialog")).toBeVisible();
      });
    }
    const interactions = [
      ["桌面宠物", "添加宠物"],
      ["存储", "清理…"],
      ["远程连接", "新建连接"],
      ["插件", "添加"],
      ["浏览器设置", "打开导入"],
      ["图片生成", "生图渠道"],
      ["终端设置", "运行位置"],
      ["搜索引擎设置", "DuckDuckGo"],
      ["电脑操控", "驱动详情与帮助"],
    ];
    for (const [label, action] of interactions)
      await attempt(`interaction-${label}`, async () => {
        const surface = await select(label);
        const button = surface.page
          .getByRole("button", { name: action, exact: true })
          .first();
        const combo = surface.page
          .getByRole("combobox", { name: action, exact: true })
          .first();
        if (label === "搜索引擎设置") {
          await button.click();
          await expect(button).toHaveAttribute("aria-pressed", "true");
          await button.click();
        } else if (await combo.count()) {
          await combo.click();
          await expect(surface.page.getByRole("listbox")).toBeVisible();
        } else if (await button.count()) await button.click();
        else
          await surface.page.getByText(action, { exact: true }).first().click();
        await capture(label, "interaction", surface);
        await surface.page.keyboard.press("Escape");
        await expect(page.locator(".settings-dialog")).toBeVisible();
      });
    await attempt("account-fields", async () => {
      const s = await select("常规");
      const edit = s.page.getByRole("button", {
        name: "编辑显示名称",
        exact: true,
      });
      await edit.click();
      const field = s.page.getByRole("textbox", {
        name: "显示名称",
        exact: true,
      });
      const initial = await field.inputValue();
      await field.fill("Preview name");
      await capture("常规", "editing", s);
      await s.page.getByRole("button", { name: "取消", exact: true }).click();
      await expect(edit).toContainText(initial);
      await edit.click();
      await field.fill("Discard this");
      await field.press("Escape");
      await expect(edit).toContainText(initial);
      await expect(page.locator(".settings-dialog")).toBeVisible();
      await page.getByRole("button", { name: "账户操作", exact: true }).click();
      await page
        .getByRole("menuitem", { name: "修改密码", exact: true })
        .click();
      const passwordDialog = page.getByRole("dialog", {
        name: "修改密码",
        exact: true,
      });
      await expect(passwordDialog).toBeVisible();
      await capture("常规", "password-dialog", s);
      await page.keyboard.press("Escape");
      await expect(passwordDialog).toBeHidden();
      await expect(edit).toBeVisible();
      check("Profile edit/cancel keeps the saved account name");
    });
    await attempt("hooks-editor", async () => {
      const s = await select("Hooks");
      await s.page
        .getByRole("button", { name: "添加规则", exact: true })
        .click();
      await s.page
        .getByRole("textbox", { name: "命令", exact: true })
        .fill("echo preview");
      await capture("Hooks", "editing", s);
      await s.page.getByRole("button", { name: "完成", exact: true }).click();
      await expect(s.page.locator(".atlas-machine")).toHaveCount(1);
      await s.page
        .getByRole("button", { name: "重新加载", exact: true })
        .click();
      check("Hooks draft/reload does not run a command");
    });
  }
  if (!interactionsOnly) {
    await open("page");
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find(
          (w) =>
            w.webContents.getURL().startsWith("yomni-application:") &&
            new URL(w.webContents.getURL()).pathname.endsWith("/index.html"),
        )
        ?.maximize(),
    );
    await expectNativeWorkbenchViewport(app, page);
    for (const label of ["外观与动效", "插件", "桌面宠物", "用量统计"].filter(
      (label) => !appearanceOnly || label === "外观与动效",
    ))
      await attempt(`4k-${label}`, async () => {
        await select(label);
        await capture(label, "maximized");
      });
    await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
    await resizeNativeWorkbench(app, page, 920, 760);
    await open("modal");
    for (const id of [
      "yomni.browser",
      "yomni.terminal",
      "yomni.imagegen",
      "yomni.hooks",
      "yomni.pets",
    ].filter(() => !appearanceOnly)) {
      const label = pages.find((p) => p.id === id).title;
      await attempt(`english-${id}`, async () => {
        const s = await select(label);
        await capture(label, "modal-english", s);
      });
    }
  }
  expect(report.errors).toEqual([]);
  expect(report.failures).toEqual([]);
} catch (cause) {
  report.failure = String(cause.stack || cause);
  process.exitCode = 1;
} finally {
  if (report.failures.length || report.errors.length) process.exitCode = 1;
  await writeFile(join(output, "report.json"), JSON.stringify(report, null, 2));
  console.log(
    "SETTINGS_PAGES_RESULT",
    JSON.stringify({
      output,
      captures: report.captures.length,
      checks: report.checks,
      failures: report.failures,
      errors: report.errors,
      failure: report.failure,
    }),
  );
  if (app) await app.close();
  await auth.close();
}
