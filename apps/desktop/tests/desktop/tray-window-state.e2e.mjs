import { _electron as electron, expect } from "@playwright/test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import {
  workbenchPage,
  prepareAccount,
  nativeContributionCall,
} from "./native-services.mjs";

const artifacts = resolve(
  "artifacts/desktop",
  `tray-window-state-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
const data = await mkdtemp(join(artifacts, "profile-"));
const env = {
  ...process.env,
  YOMNI_TEST_DATA: data,
  YOMNI_DATA_DIR: data,
  ELECTRON_RENDERER_URL: "",
};
for (const key of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_PLUGINS_DIR",
  "YOMNI_TRUSTED_CORE_PLUGINS_DIR",
])
  delete env[key];
if (process.env.YOMNI_E2E_PLUGINS ?? process.env.YOMNI_E2E_PLUGINS) {
  env.YOMNI_PLUGINS_DIR =
    process.env.YOMNI_E2E_PLUGINS ?? process.env.YOMNI_E2E_PLUGINS;
  env.YOMNI_TRUSTED_CORE_PLUGINS_DIR =
    process.env.YOMNI_E2E_PLUGINS ?? process.env.YOMNI_E2E_PLUGINS;
  env.YOMNI_DEFAULT_CONFIG = resolve("config/default.yml");
}
const result = { artifacts, passed: false, cases: [], errors: [] };
let app, page;
const call = (alias, method, input) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
  );
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env,
  });
  page = await workbenchPage(app);
  page.on("pageerror", (error) => result.errors.push(error.message));
  await prepareAccount(page);
  await page.locator(".workspace").first().waitFor({ state: "visible" });
  const window = await app.browserWindow(page);
  const originalId = await window.evaluate((window) => window.id);
  const normal = await app.evaluate(({ screen }) => {
    const area = screen.getPrimaryDisplay().workArea;
    return {
      x: area.x + 40,
      y: area.y + 40,
      width: Math.min(1100, area.width - 80),
      height: Math.min(760, area.height - 80),
    };
  });
  const send = (channel, payload) =>
    window.evaluate(
      (window, { channel, payload }) =>
        window.webContents.send(channel, payload),
      { channel, payload },
    );
  const state = () =>
    window.evaluate((window) => ({
      id: window.id,
      bounds: window.getBounds(),
      normal: window.getNormalBounds(),
      maximized: window.isMaximized(),
      minimized: window.isMinimized(),
      visible: window.isVisible(),
    }));
  const conversation = await call("workflowWrite", "create", {
    args: [undefined],
  });
  // Exercise the real tray callbacks through their native event transport.
  // Physical Windows notification-area clicks are outside this automated check.
  await send("yomni.application.tray.action", { id: "close:hide" });
  await page.waitForTimeout(300);
  for (const entry of [
    "activate",
    "show",
    "new-conversation",
    `conversation:${conversation.id}`,
  ]) {
    for (const mode of [
      "normal",
      "maximized",
      "minimized-normal",
      "minimized-maximized",
    ]) {
      await window.evaluate((window, normal) => {
        if (window.isMinimized()) window.restore();
        window.unmaximize();
        window.setBounds(normal);
        window.show();
      }, normal);
      await expect.poll(async () => (await state()).maximized).toBe(false);
      // Windows can round requested DIP bounds at fractional display scaling.
      // Compare restoration against the actual settled bounds below.
      await expect
        .poll(async () => {
          const actual = (await state()).bounds;
          return Math.max(
            ...Object.keys(normal).map((key) =>
              Math.abs(actual[key] - normal[key]),
            ),
          );
        })
        .toBeLessThanOrEqual(2);
      if (mode.endsWith("maximized")) {
        await window.evaluate((window) => window.maximize());
        await expect.poll(async () => (await state()).maximized).toBe(true);
      }
      const before = await state();
      if (mode.startsWith("minimized")) {
        await window.evaluate((window) => window.minimize());
        await expect.poll(async () => (await state()).minimized).toBe(true);
        // Minimized windows cannot receive the titlebar close gesture. Hide via
        // the same public native operation, and await its completion before reveal.
        await page.evaluate(() => globalThis.yomniPlatform.window.hide());
      } else {
        // Close follows the actual remembered tray policy and retains this window.
        await window.evaluate((window) => window.close());
      }
      await expect.poll(async () => (await state()).visible).toBe(false);
      await send(
        entry === "activate"
          ? "yomni.application.tray.activate"
          : "yomni.application.tray.action",
        entry === "activate" ? undefined : { id: entry },
      );
      await expect
        .poll(async () => {
          const value = await state();
          return {
            visible: value.visible,
            minimized: value.minimized,
            maximized: value.maximized,
          };
        })
        .toEqual({
          visible: true,
          minimized: false,
          maximized: before.maximized,
        });
      await expect
        .poll(async () => (await state()).bounds)
        .toEqual(before.bounds);
      const after = await state();
      expect(after.id).toBe(originalId);
      expect(after.normal).toEqual(before.normal);
      result.cases.push({ entry, mode, before, after });
      if (entry === "activate" && !mode.startsWith("minimized")) {
        await page.waitForTimeout(400);
        await page.screenshot({ path: join(artifacts, `${mode}.png`) });
      }
    }
  }
  expect(result.errors).toEqual([]);
  const closed = app.waitForEvent("close");
  void call("application", "quit").catch(() => {});
  await closed;
  app = undefined;
  result.passed = true;
} catch (error) {
  result.failure = String(error.stack ?? error);
  if (page && !page.isClosed())
    await page
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
  throw error;
} finally {
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  if (app) await app.evaluate(({ app }) => app.exit(1)).catch(() => {});
  console.log(
    JSON.stringify({
      artifacts,
      passed: result.passed,
      cases: result.cases.length,
      errors: result.errors,
      failure: result.failure,
    }),
  );
}
