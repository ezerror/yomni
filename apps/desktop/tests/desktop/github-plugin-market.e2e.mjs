import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { nativeContributionCall, workbenchPage } from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
process.chdir(host);
const releasesRoot = join(host, "artifacts/github-plugin-release");
const releases = JSON.parse(
  await readFile(join(releasesRoot, "releases.json"), "utf8"),
);
const live = process.env.YOMNI_GITHUB_MARKET_LIVE === "1";
const artifacts = join(
  host,
  "artifacts/desktop",
  `github-plugin-market-${Date.now()}`,
);
const profile = join(artifacts, "profile");
await mkdir(profile, { recursive: true });
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
const configFile = join(artifacts, "fixture.yml");
await writeFile(configFile, stringify(config));
const plugins = await prepareBundledPlugins();
const bootstrap = join(artifacts, "bootstrap.mjs");
await writeFile(
  bootstrap,
  `
import { app, net } from "electron";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { readFile } from "node:fs/promises";
app.setPath("userData", ${JSON.stringify(profile)});
const releases = ${JSON.stringify(releases)};
if (${JSON.stringify(!live)}) {
  const original = net.request.bind(net);
  net.request = (input, ...args) => {
    const url = typeof input === "string" ? input : input.url;
    const release = releases.find(r => url === "https://api.github.com/repos/" + r.repository + "/releases/latest" || url.startsWith("https://github.com/" + r.repository + "/releases/download/"));
    if (!release) return original(input, ...args);
    const request = new EventEmitter();
    request.setHeader = () => {};
    request.abort = () => { request.aborted = true; request.emit("close"); };
    request.end = () => { void (async () => {
      const base = "https://github.com/" + release.repository + "/releases/download/" + release.tag + "/";
      let bytes;
      if (url.includes("api.github.com")) bytes = Buffer.from(JSON.stringify({ tag_name: release.tag, draft: false, prerelease: false, body: release.notes, assets: [
        { name: "plugin-release.json", browser_download_url: base + "plugin-release.json" },
        { name: release.name, browser_download_url: base + release.name, size: release.bytes }
      ] }));
      else bytes = await readFile(release.directory + "/" + (url.endsWith("plugin-release.json") ? "plugin-release.json" : release.name));
      if (request.aborted) return;
      const response = Readable.from([bytes]);
      response.statusCode = 200; response.headers = { "content-length": String(bytes.length) };
      request.emit("response", response);
      response.once("end", () => request.emit("close"));
    })().catch(error => request.emit("error", error)); };
    return request;
  };
}
await import(${JSON.stringify(pathToFileURL(join(host, "out/main/index.js")).href)});
`,
);
const env = {
  ...process.env,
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
  "GH_TOKEN",
  "GITHUB_TOKEN",
])
  delete env[key];
const result = { live, artifacts, checks: [], screenshots: [], pageErrors: [] };
const logs = [];
let app, page;
const call = (alias, method, input = {}) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
  );
async function launch() {
  app = await electron.launch({ args: [bootstrap], cwd: host, env });
  app.on("window", (target) =>
    target.on("pageerror", (error) => result.pageErrors.push(error.message)),
  );
  for (const stream of [app.process().stdout, app.process().stderr])
    stream?.on("data", (chunk) => logs.push(String(chunk)));
  page = await workbenchPage(app);
  page.setDefaultTimeout(25_000);
  await expect(page.locator(".application-layout")).toBeVisible();
  await resizeNativeWorkbench(app, page, 1280, 850);
  await page.locator('[data-workbench-id="plugins"]').click();
}
async function quit() {
  const closed = app.waitForEvent("close", { timeout: 10_000 });
  void call("application", "quit").catch(() => {});
  await closed.catch(() => app.process().kill());
  app = undefined;
}
async function capture(name) {
  if (name.startsWith("market-"))
    await page
      .getByRole("heading", { name: /^(插件市场|Plugin market)$/ })
      .scrollIntoViewIfNeeded();
  await page.mouse.move(5, 400);
  await page.waitForTimeout(500);
  const file = join(artifacts, name + ".png");
  await page.screenshot({ path: file });
  result.screenshots.push(file);
  assert.equal(
    await page
      .locator(".plugin-settings-view")
      .evaluate((node) => node.scrollWidth > node.clientWidth + 1),
    false,
  );
}
const cards = () => page.locator(".market-catalog-grid .yomni-catalog-card");
async function market() {
  await page.getByRole("tab", { name: /^(发现|Discover)$/ }).click();
  await page.getByRole("tab", { name: /^(插件|Plugins)$/ }).click();
  await expect(cards()).toHaveCount(7, { timeout: 60_000 });
}
try {
  await launch();
  await market();
  result.checks.push("first-open-seven-github-plugins");
  await capture("market-light");
  const first = cards().filter({ hasText: "番茄钟" });
  await first.getByRole("button", { name: "番茄钟", exact: true }).click();
  await expect(page.locator(".market-detail")).toBeVisible();
  await capture("detail-light");
  await page.locator(".yomni-extension-back").click();
  await page
    .getByRole("button", { name: "从其他来源安装", exact: true })
    .press("Enter");
  await expect(page.getByRole("dialog")).toContainText("GitHub");
  await capture("source-dialog-light");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  for (const release of releases) {
    const name = release.title;
    const card = cards().filter({
      has: page.getByRole("button", { name, exact: true }),
    });
    await card.getByRole("button", { name: "安装", exact: true }).click();
    await expect(page.getByRole("dialog")).toContainText(name, {
      timeout: 120_000,
    });
    if (release.plugin === "pomodoro-timer") await capture("install-review");
    await page
      .getByRole("button", { name: "确认安装与权限", exact: true })
      .click();
    const completed = page.getByRole("dialog", {
      name: "插件安装完成",
      exact: true,
    });
    await expect(completed).toBeVisible({ timeout: 60_000 });
    await completed
      .getByRole("button", {
        name: release.plugin === "pomodoro-timer" ? "立即开启" : "暂不开启",
        exact: true,
      })
      .click();
    await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 60_000 });
    // Installing opens the installed detail through the ordinary manager navigation.
    await market();
    await expect(
      cards()
        .filter({ hasText: name })
        .getByRole("button", { name: "管理", exact: true }),
    ).toBeVisible();
    result.checks.push("installed-" + release.plugin);
  }
  await page.getByRole("tab", { name: "已安装", exact: true }).click();
  const installed = await call("pluginCatalog", "list");
  assert.equal(
    installed.plugins.find(
      (item) => item.manifest.id === "yomni.pomodoro-timer",
    )?.state,
    "active",
  );
  result.checks.push("pomodoro-enabled-through-install-prompt");
  await capture("installed-seven");
  await quit();
  await launch();
  await market();
  for (const release of releases)
    await expect(
      cards()
        .filter({ hasText: release.title })
        .getByRole("button", { name: "管理", exact: true }),
    ).toBeVisible();
  assert.equal(
    (await call("pluginCatalog", "list")).plugins.find(
      (item) => item.manifest.id === "yomni.pomodoro-timer",
    )?.state,
    "active",
  );
  result.checks.push("seven-installations-survive-restart");
  for (const mode of ["dark", "light"]) {
    await call("appearance", "setMode", { mode });
    await resizeNativeWorkbench(app, page, 760, 850);
    await capture("market-" + mode + "-760");
    await page
      .getByRole("button", { name: "从其他来源安装", exact: true })
      .click();
    await capture("source-dialog-" + mode + "-760");
    await page.keyboard.press("Escape");
  }
  result.checks.push("themes-narrow-dialog-keyboard");
  assert.deepEqual(result.pageErrors, []);
  result.passed = true;
} catch (error) {
  result.error = error.stack;
  if (page && !page.isClosed()) {
    result.ui = await page
      .locator("body")
      .ariaSnapshot()
      .catch(() => "unavailable");
    await page
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
  }
  throw error;
} finally {
  if (app) await app.close();
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  await writeFile(join(artifacts, "console.log"), logs.join(""));
  console.log(
    JSON.stringify({ artifacts, passed: result.passed, checks: result.checks }),
  );
}
