import assert from "node:assert/strict";
import { _electron as electron, expect } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { workbenchPage, nativeServiceCall } from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const desktop = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const output = join(
  desktop,
  "artifacts/desktop",
  `control-layout-${Date.now()}`,
);
await mkdir(output, { recursive: true });
const config = parse(
  await readFile(join(desktop, "config/default.yml"), "utf8"),
);
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
const configFile = join(output, "fixture.yml");
await writeFile(configFile, stringify(config));
const plugins = await prepareBundledPlugins();
const env = {
  ...process.env,
  YOMNI_TEST_DATA: join(output, "profile"),
  YOMNI_DATA_DIR: join(output, "profile"),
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
  plugins,
  checks: [],
  captures: [],
  errors: [],
  passed: false,
};
const check = (name, evidence) => {
  report.checks.push({ name, evidence });
  console.log("PASS", name);
};
let app, page;
async function capture(name, target = page) {
  await page.mouse.move(1, 1);
  await target.waitForTimeout(500);
  const path = join(output, `${name}.png`);
  await target.screenshot({ path, animations: "disabled" });
  report.captures.push(path);
}
async function settings(label) {
  const compact = page.locator(".yomni-settings-compact-navigation");
  await expect(async () => {
    if (await compact.isVisible()) {
      await compact.getByRole("combobox").click({ timeout: 1500 });
      await page
        .getByRole("option", { name: label, exact: true })
        .click({ timeout: 1500 });
    } else {
      await page
        .locator(".settings-nav")
        .getByRole("button", { name: label, exact: true })
        .click({ timeout: 1500 });
    }
  }).toPass({ timeout: 15000, intervals: [100, 300, 500] });
  let selected;
  await expect
    .poll(
      async () => {
        const visible = await app.evaluate(async ({ BrowserWindow }) => {
          const views = BrowserWindow.getAllWindows()
            .flatMap((w) => w.contentView.children)
            .filter(
              (v) =>
                v.webContents?.getURL().startsWith("yomni-plugin-ui:") &&
                v.getVisible() &&
                v.getBounds().width,
            );
          for (const view of views)
            await view.webContents.executeJavaScript(
              `globalThis.__layoutView = ${view.webContents.id}`,
            );
          return views.map((v) => ({
            id: v.webContents.id,
            url: v.webContents.getURL(),
          }));
        });
        for (const view of visible.reverse())
          for (const target of app
            .context()
            .pages()
            .filter((p) => p.url() === view.url))
            if (
              (await target.evaluate(() => globalThis.__layoutView)) ===
                view.id &&
              (await target
                .locator("h1")
                .filter({ hasText: label })
                .first()
                .isVisible())
            ) {
              selected = target;
              return true;
            }
        if (
          !visible.length &&
          (await page
            .locator("h1")
            .filter({ hasText: label })
            .first()
            .isVisible())
        ) {
          selected = page;
          return true;
        }
        return false;
      },
      { timeout: 20000 },
    )
    .toBe(true);
  return selected;
}
try {
  app = await electron.launch({
    args: [
      join(desktop, "tests/desktop/bootstrap.mjs"),
      "--remote-debugging-address=127.0.0.1",
      "--remote-debugging-port=9367",
    ],
    cwd: desktop,
    env,
  });
  app
    .context()
    .on("page", (p) =>
      p.on("pageerror", (error) => report.errors.push(error.message)),
    );
  page = await workbenchPage(app);
  page.on("pageerror", (error) => report.errors.push(error.message));
  page.setDefaultTimeout(15000);
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  await page.reload();
  await expect(page.locator(".composer textarea")).toBeVisible();
  for (const scene of [
    { width: 1600, height: 960, mode: "light" },
    { width: 1320, height: 900, mode: "dark" },
    { width: 760, height: 720, mode: "light" },
    { width: 920, height: 780, mode: "dark" },
  ]) {
    const name = `${scene.mode}-${scene.width}`;
    await resizeNativeWorkbench(app, page, scene.width, scene.height);
    await nativeServiceCall(page, "appearance", "setMode", {
      mode: scene.mode,
    });
    await page.waitForTimeout(350);
    const newChat = page.locator(".app-sidebar-new:visible");
    const icon = await newChat.locator("svg").first().boundingBox();
    const navIcon = await page
      .locator(".app-sidebar .yomni-sidebar-navigation-button[data-workbench-id]:visible svg")
      .first()
      .boundingBox();
    assert(
      icon && navIcon && Math.abs(icon.x - navIcon.x) < 2,
      `New conversation icon is misaligned: ${JSON.stringify({ icon, navIcon })}`,
    );
    check(`${name}: new conversation shares the navigation icon baseline`, {
      x: icon.x,
      navigationX: navIcon.x,
    });
    await capture(`${name}-sidebar`);

    await page.keyboard.press("Control+,");
    await expect(page.locator(".settings-nav")).toBeAttached();
    const general = await settings("常规");
    const settingsPage = general
      .locator(".yomni-settings-page:visible")
      .first();
    await expect(settingsPage).toBeVisible();
    const centered = await settingsPage.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const parent = el.parentElement;
      const left =
        r.left - parent.getBoundingClientRect().left - parent.clientLeft;
      return {
        left,
        right: parent.clientWidth - left - r.width,
        width: r.width,
        parentWidth: parent.clientWidth,
      };
    });
    assert(
      Math.abs(centered.left - centered.right) < 2,
      `Settings column is not centered: ${JSON.stringify(centered)}`,
    );
    check(`${name}: settings content column is centered`, centered);
    await capture(`${name}-settings`, general);

    const agents = await settings("智能体");
    await expect(agents.locator(".yomni-record-open").first()).toBeVisible();
    const rows = await agents
      .locator(".yomni-record-open")
      .evaluateAll((nodes) =>
        nodes.map((el) => {
          const rect = el.getBoundingClientRect();
          const avatar = el
            .querySelector(".yomni-record-avatar")
            .getBoundingClientRect();
          const arrow = el
            .querySelector(".yomni-record-chevron")
            .getBoundingClientRect();
          return {
            width: rect.width,
            height: rect.height,
            avatarHeight: avatar.height,
            arrowRight: arrow.right,
          };
        }),
      );
    assert(rows.length >= 2);
    assert(
      Math.max(...rows.map((r) => r.arrowRight)) -
        Math.min(...rows.map((r) => r.arrowRight)) <
        2,
      `Record arrows drift: ${JSON.stringify(rows)}`,
    );
    assert(
      rows.every((r) => r.height >= r.avatarHeight),
      `Record avatars are clipped: ${JSON.stringify(rows)}`,
    );
    check(`${name}: record metadata aligns and avatars fit`, rows);
    await capture(`${name}-agents`, agents);
    const pets = await settings("桌面宠物");
    const preview = pets.locator(".pets-card-select .pets-preview").first();
    await expect(preview).toBeVisible();
    assert(
      (await preview.boundingBox()).height >= 100,
      "Pet card preview collapsed",
    );
    check(`${name}: card button retains its content height`);
    await capture(`${name}-pets`, pets);
    await page.getByRole("button", { name: "新对话", exact: true }).click();
    await expect(page.locator(".composer textarea")).toBeVisible();
    await page.getByRole("tab", { name: "伙伴", exact: true }).click();
    await expect(
      page.getByRole("button", { name: /^伙伴操作:/ }),
    ).toBeVisible();
    await page.getByRole("button", { name: /^伙伴操作:/ }).click();
    await page.getByRole("menuitem", { name: "个人档案", exact: true }).click();
    const navigation = page.locator(".yomni-assistant-profile-sidebar > nav");
    await expect(navigation).toBeVisible();
    const icons = await navigation
      .locator("button > svg")
      .evaluateAll((nodes) => nodes.map((el) => el.getBoundingClientRect().x));
    assert(icons.length >= 5);
    assert(
      Math.max(...icons) - Math.min(...icons) < 2,
      `Assistant navigation icons drift: ${JSON.stringify(icons)}`,
    );
    check(`${name}: assistant navigation icons share one column`, icons);
    await capture(`${name}-assistant`);
    for (const label of ["记忆", "子智能体", "工具", "工作区"])
      await navigation
        .getByRole("button", { name: label, exact: true })
        .click();
    await page.getByRole("button", { name: "返回聊天", exact: true }).click();
    await page.getByRole("tab", { name: "编程", exact: true }).click();
    await expect(page.locator(".composer textarea")).toBeVisible();
  }
  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  report.failure = String(error.stack ?? error);
  console.error(report.failure);
  if (page && !page.isClosed()) await capture("failure").catch(() => {});
  process.exitCode = 1;
} finally {
  await writeFile(join(output, "result.json"), JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify({
      output,
      passed: report.passed,
      checks: report.checks.length,
      errors: report.errors.length,
    }),
  );
  if (app && process.argv.includes("--keep-open"))
    await app.waitForEvent("close", { timeout: 0 });
  else if (app) await app.close();
}
