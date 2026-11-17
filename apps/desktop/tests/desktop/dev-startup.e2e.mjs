import { chromium, expect } from "@playwright/test";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { join, resolve } from "node:path";
import {
  workbenchPage,
  prepareAccount,
  nativeServiceCall,
} from "./native-services.mjs";

const root = resolve("../..");
const artifacts = resolve("artifacts/desktop", `dev-startup-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
const started = performance.now();
const result = {
  artifacts,
  timings: {},
  errors: [],
  consoleErrors: [],
  screenshots: [],
};
const mark = (key) => {
  result.timings[key] = Math.round(performance.now() - started);
  console.log(key, result.timings[key]);
};
const env = {
  ...process.env,
  REMOTE_DEBUGGING_PORT: "0",
  YOMNI_STARTUP_PROFILE: "1",
};
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(
  process.execPath,
  [
    join(process.env.APPDATA, "npm/node_modules/npm/bin/npm-cli.js"),
    "run",
    "dev",
    "--",
    "--user-dir",
    join(artifacts, "profile"),
  ],
  { cwd: root, env, windowsHide: true },
);
const log = createWriteStream(join(artifacts, "startup.log"));
let output = "",
  browser,
  page;
const endpoint = new Promise((accept, reject) => {
  const collect = (chunk) => {
    log.write(chunk);
    output += chunk.toString();
    const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
    if (match) accept(match[1]);
  };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  child.once("error", reject);
  child.once("exit", (code) =>
    reject(new Error(`dev exited before debugger: ${code}`)),
  );
});
let timer;
let quitRequested = false;
try {
  const url = await Promise.race([
    endpoint,
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("dev startup acceptance timeout")),
        120000,
      );
    }),
  ]);
  clearTimeout(timer);
  mark("debugger");
  browser = await chromium.connectOverCDP(url);
  const watch = (p) => {
    p.on("pageerror", (error) =>
      result.errors.push(`${p.url()}: ${error.message}`),
    );
    p.on("console", (message) => {
      if (message.type() === "error")
        result.consoleErrors.push(`${p.url()}: ${message.text()}`);
    });
  };
  for (const context of browser.contexts()) {
    context.pages().forEach(watch);
    context.on("page", watch);
  }
  page = await workbenchPage({
    windows: () => browser.contexts().flatMap((context) => context.pages()),
  });
  mark("frontend");
  await page.screenshot({ path: join(artifacts, "account.png") });
  result.screenshots.push(join(artifacts, "account.png"));
  await prepareAccount(page);
  mark("accountReady");
  await expect(
    page.getByRole("textbox", { name: /^(消息|Message)$/ }),
  ).toBeVisible({ timeout: 60000 });
  mark("composer");
  await page.screenshot({ path: join(artifacts, "workbench.png") });
  result.screenshots.push(join(artifacts, "workbench.png"));
  const rpcStart = performance.now();
  for (let index = 0; index < 10; index++)
    await nativeServiceCall(page, "pluginCatalog", "list");
  result.timings.tenCatalogCalls = Math.round(performance.now() - rpcStart);
  await page
    .getByRole("textbox", { name: /^(消息|Message)$/ })
    .fill("Startup responsiveness check");
  await expect(
    page.getByRole("textbox", { name: /^(消息|Message)$/ }),
  ).toHaveValue("Startup responsiveness check");
  mark("interaction");
  await page.getByRole("button", { name: /^(Account menu|账户菜单)$/ }).click();
  await page.getByRole("menuitem", { name: /^(Settings|设置)/ }).click();
  await expect(page.locator(".settings-nav")).toBeVisible();
  const settings = await nativeServiceCall(page, "pluginCatalog", "settings");
  const selectedSettings = settings
    .filter((item) => item.enabled && item.renderMode !== "host-injection")
    .filter((item) => ["yomni.prompt-manager", "yomni.hooks"].includes(item.id));
  for (const descriptor of selectedSettings) {
    const names = [
      descriptor.title,
      ...Object.values(descriptor.locales ?? {}).map((item) => item.title),
    ].filter(Boolean);
    await page
      .locator(".settings-nav")
      .getByRole("button", {
        name: new RegExp("^(?:" + names.join("|") + ")$"),
      })
      .click();
  }
  await expect
    .poll(
      () =>
        browser
          .contexts()
          .flatMap((context) => context.pages())
          .filter((item) => item.url().startsWith("yomni-plugin-ui:")).length,
    )
    .toBeGreaterThanOrEqual(2);
  result.pluginViews = [];
  for (const view of browser
    .contexts()
    .flatMap((context) => context.pages())
    .filter((item) => item.url().startsWith("yomni-plugin-ui:"))) {
    await expect(view.locator("body")).not.toHaveText("");
    result.pluginViews.push({
      url: view.url(),
      text: (await view.locator("body").innerText()).slice(0, 200),
    });
  }
  mark("twoPluginSettings");
  const theme = () =>
    page
      .locator(".settings-nav")
      .getByRole("button", { name: /^(Theme|主题设置)$/ });
  await theme().click();
  for (const mode of ["dark", "light"]) {
    await page.getByRole("combobox", { name: /^(Mode|显示模式)$/ }).click();
    await page
      .getByRole("option", {
        name: mode === "dark" ? /^(Dark|深色)$/ : /^(Light|浅色)$/,
      })
      .click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
  }
  if (!process.argv.includes("--theme-only")) {
    await page.locator('[data-workbench-id="plugins"]').click();
    await expect(
      page.locator(".extension-list .yomni-extension-catalog-item").first(),
    ).toBeVisible();
    await page
      .locator(".extension-add-menu-trigger")
      .getByRole("button")
      .click();
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await page
      .getByRole("textbox", { name: /^(Search|搜索)/ })
      .fill("yomni.prompt-manager");
    await expect(
      page.locator(".extension-list .yomni-extension-catalog-item"),
    ).toHaveCount(1);
    await page
      .locator(
        ".extension-list .yomni-extension-catalog-item .yomni-manage-item-copy",
      )
      .click();
    await expect(page.locator(".yomni-extension-detail-header h1")).toBeVisible();
  }
  mark("themesAndPluginDetail");

  const disconnected = new Promise((resolve) =>
    browser.once("disconnected", resolve),
  );
  quitRequested = true;
  result.beforeQuitPages = browser
    .contexts()
    .flatMap((context) => context.pages())
    .map((page) => page.url());
  void nativeServiceCall(page, "application", "quit").then(
    () => {
      result.quitAccepted = true;
    },
    (error) => {
      result.quitError = String(error);
    },
  );
  let quitTimer;
  try {
    await Promise.race([
      disconnected,
      new Promise((_, reject) => {
        quitTimer = setTimeout(
          () => reject(new Error("Native application did not quit")),
          20000,
        );
      }),
    ]);
    result.nativeQuit = true;
  } finally {
    clearTimeout(quitTimer);
  }
  result.passed = true;
} catch (error) {
  result.failure = error.stack;
  console.error(error);
  if (page && !quitRequested) {
    await page
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
    result.dom = (
      await page
        .locator("body")
        .innerText()
        .catch(() => "")
    ).slice(0, 12000);
  }
} finally {
  clearTimeout(timer);
  if (!quitRequested && page && !page.isClosed())
    await page
      .evaluate(() => globalThis.yomniPlatform.window.close())
      .catch(() => {});
  await new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    const t = setTimeout(resolve, 8000);
    child.once("exit", () => {
      clearTimeout(t);
      resolve();
    });
  });
  result.devServerStayedAlive = child.exitCode === null;
  if (child.exitCode === null)
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
    });
  await browser?.close().catch(() => {});
  log.end();
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify(result));
}
if (!result.passed) process.exitCode = 1;
