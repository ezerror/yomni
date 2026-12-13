import { _electron as electron, expect } from "@playwright/test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  workbenchPage,
  prepareAccount,
  nativeContributionCall,
} from "./native-services.mjs";

const artifacts = resolve("artifacts/desktop", `plugin-switches-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
const data = await mkdtemp(join(artifacts, "profile-"));
const env = {
  ...process.env,
  YOMNI_TEST_DATA: data,
  YOMNI_DATA_DIR: data,
  ELECTRON_RENDERER_URL: "",
};
for (const name of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_PLUGINS_DIR",
  "YOMNI_TRUSTED_CORE_PLUGINS_DIR",
])
  delete env[name];
if (process.env.YOMNI_E2E_PLUGINS ?? process.env.YOMNI_E2E_PLUGINS) {
  env.YOMNI_PLUGINS_DIR =
    process.env.YOMNI_E2E_PLUGINS ?? process.env.YOMNI_E2E_PLUGINS;
  env.YOMNI_TRUSTED_CORE_PLUGINS_DIR =
    process.env.YOMNI_E2E_PLUGINS ?? process.env.YOMNI_E2E_PLUGINS;
  env.YOMNI_DEFAULT_CONFIG = resolve("config/default.yml");
}
const errors = [],
  logs = [];
const result = { artifacts, passed: false, steps: [] };
let app, page;
const paint = (element) => {
  const style = getComputedStyle(element);
  return {
    checked: element.getAttribute("aria-checked"),
    disabled: element.disabled,
    background: style.backgroundColor,
    opacity: style.opacity,
    thumb: getComputedStyle(element.querySelector(".yomni-switch-thumb"))
      .transform,
  };
};
async function expectAccent(control) {
  await expect(control).toBeChecked();
  await expect
    .poll(() =>
      control.evaluate((element) => {
        const probe = document.createElement("span");
        probe.style.background = "var(--yomni-accent)";
        element.append(probe);
        const expected = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return getComputedStyle(element).backgroundColor === expected;
      }),
    )
    .toBe(true);
}
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env,
  });
  for (const stream of [app.process().stdout, app.process().stderr])
    stream?.on("data", (chunk) => logs.push(String(chunk)));
  app.on("window", (target) =>
    target.on("pageerror", (error) => errors.push(error.message)),
  );
  page = await workbenchPage(app);
  page.on("pageerror", (error) => errors.push(error.message));
  await expect(page.locator(".account-login-card")).toBeVisible({
    timeout: 30000,
  });
  await prepareAccount(page);
  await page
    .locator(".activity-bar")
    .getByRole("button", { name: /^(插件|Plugins)$/ })
    .click();
  const raw = JSON.parse(
    await readFile(
      resolve("../../plugins/websearch/yomni-manifest.json"),
      "utf8",
    ),
  );
  const targetName = raw.locales?.["zh-CN"]?.name ?? raw.title;
  const cards = page.locator(".extension-list .yomni-extension-catalog-item");
  const targetCard = cards
    .filter({ has: page.locator("strong", { hasText: targetName }) })
    .first();
  const otherCard = cards.filter({
    has: page.locator("strong", { hasText: /^(图片生成|Image generation)$/ }),
  });
  const target = targetCard.getByRole("switch");
  const other = otherCard.getByRole("switch");
  await expect(target).toBeChecked();
  await expect(other).toBeChecked();
  await expectAccent(target);
  await expectAccent(other);
  await page.waitForTimeout(250);
  const baseline = await other.evaluate(paint);
  await other.evaluate((element, baseline) => {
    globalThis.__switchObservation = { frames: 0, changes: [], running: true };
    const check = () => {
      const sample = globalThis.__switchObservation;
      if (!sample.running) return;
      const style = getComputedStyle(element);
      const value = {
        checked: element.getAttribute("aria-checked"),
        disabled: element.disabled,
        background: style.backgroundColor,
        opacity: style.opacity,
        thumb: getComputedStyle(element.querySelector(".yomni-switch-thumb"))
          .transform,
      };
      sample.frames++;
      if (JSON.stringify(value) !== JSON.stringify(baseline))
        sample.changes.push(value);
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  }, baseline);
  await target.click();
  await expect(target).not.toBeChecked({ timeout: 30000 });
  await expect(target).toBeEnabled();
  const observation = await page.evaluate(() => {
    globalThis.__switchObservation.running = false;
    return globalThis.__switchObservation;
  });
  expect(observation.frames).toBeGreaterThan(0);
  expect(observation.changes).toEqual([]);
  await expect(other).toBeChecked();
  await expect(other).toBeEnabled();
  result.observation = observation;
  await target.click();
  await expectAccent(target);
  await expect(target).toBeEnabled();
  await page.screenshot({ path: join(artifacts, "01-list-light.png") });
  result.steps.push(
    "Toggling WebSearch leaves Image generation unchanged in every sampled frame",
  );
  await targetCard.press("Enter");
  await expect(page.locator(".yomni-extension-detail-header")).toBeVisible();
  await page.locator(".yomni-extension-detail-header").scrollIntoViewIfNeeded();
  await expectAccent(
    page.locator(".yomni-extension-detail-header").getByRole("switch"),
  );
  await page.screenshot({ path: join(artifacts, "02-detail-light.png") });
  await page
    .getByRole("button", { name: /^(账户菜单|Account menu)$/ })
    .first()
    .click();
  await page.getByRole("menuitem", { name: /^(外观|Appearance)$/ }).focus();
  await page.keyboard.press("ArrowRight");
  await page.getByRole("menuitem", { name: /^(明暗模式|Color mode)$/ }).focus();
  await page.keyboard.press("ArrowRight");
  await page.getByRole("menuitem", { name: /^(深色|Dark)$/ }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expectAccent(
    page.locator(".yomni-extension-detail-header").getByRole("switch"),
  );
  await page.screenshot({ path: join(artifacts, "03-detail-dark.png") });
  await page.locator(".yomni-extension-back").click();
  await expectAccent(target);
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((window) => window.webContents.getURL().endsWith("/index.html"))
      .setBounds({ width: 950, height: 760 }),
  );
  await page.screenshot({ path: join(artifacts, "04-list-dark-narrow.png") });
  result.steps.push(
    "Shared accent switches in list and details, light/dark themes and a narrow native window",
  );
  await page
    .getByRole("button", { name: /^(账户菜单|Account menu)$/ })
    .first()
    .click();
  await page
    .getByRole("menuitem", { name: /^(设置|Settings)(?:\s|$)/ })
    .first()
    .click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: /^(终端设置|Terminal settings)$/ })
    .click();
  let terminal;
  await expect
    .poll(
      async () => {
        for (const target of app.windows()) {
          if (
            target.url().startsWith("yomni-plugin-ui:") &&
            (await target.locator(".terminal-settings-ui").count())
          )
            terminal = target;
        }
        return Boolean(terminal);
      },
      { timeout: 30000 },
    )
    .toBe(true);
  const gpu = terminal.getByRole("switch", {
    name: /^(启用 GPU 渲染|Enable GPU rendering)$/,
  });
  await expect(gpu).toBeVisible();
  await expect(gpu).toBeEnabled();
  if (!(await gpu.isChecked())) await gpu.click();
  await expectAccent(gpu);
  await gpu.scrollIntoViewIfNeeded();
  await terminal.screenshot({
    path: join(artifacts, "05-independent-settings.png"),
  });
  result.nativeViews = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .filter((window) => window.webContents.getURL().endsWith("/index.html"))
      .flatMap((window) =>
        window.contentView.children
          .filter((view) =>
            view.webContents?.getURL().startsWith("yomni-plugin-ui:"),
          )
          .map((view) => ({
            url: view.webContents.getURL(),
            bounds: view.getBounds(),
            visible: view.getVisible(),
          })),
      ),
  );
  expect(
    result.nativeViews.some(
      (view) => view.visible && view.bounds.width > 0 && view.bounds.height > 0,
    ),
  ).toBe(true);
  result.steps.push(
    "Independent terminal settings inherit the same accent switch styling",
  );
  expect(errors).toEqual([]);
  const closed = app.waitForEvent("close");
  void nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    "application",
    "quit",
  ).catch(() => {});
  await closed;
  app = undefined;
  result.passed = true;
} catch (error) {
  result.failure = String(error?.stack ?? error);
  if (page && !page.isClosed()) {
    await page
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
    await writeFile(
      join(artifacts, "failure.html"),
      await page.content(),
    ).catch(() => {});
  }
  throw error;
} finally {
  result.errors = errors;
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  await writeFile(join(artifacts, "runtime.log"), logs.join(""));
  if (app) await app.evaluate(({ app }) => app.exit(1)).catch(() => {});
  console.log(JSON.stringify(result, null, 2));
}
