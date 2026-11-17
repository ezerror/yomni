import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  nativeServiceCall,
  prepareAccount,
  workbenchPage,
} from "./native-services.mjs";

// Run against the already prepared production bootstrap; this script never builds plugins.
// The only mocked port is Electron's directory picker. Browser's backend, native
// extension loading, public confirmation dialogs and all extension actions are real.
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const artifacts = join(
  desktop,
  "artifacts/desktop",
  `browser-extension-plugin-${Date.now()}`,
);
const profile = join(artifacts, "profile");
const extensionRoot = join(artifacts, "unpacked-extension");
const extensionName = `Local acceptance extension ${Date.now()}`;
const marker = `YOMNI_EXTENSION_${Date.now()}`;
await mkdir(profile, { recursive: true });
await mkdir(extensionRoot, { recursive: true });
const manifest = {
  manifest_version: 3,
  name: extensionName,
  description: "Local-only production plugin acceptance fixture",
  version: "1.0.0",
  action: { default_popup: "popup.html" },
  options_page: "options.html",
  content_scripts: [
    {
      matches: ["http://127.0.0.1/*"],
      js: ["content.js"],
      run_at: "document_idle",
    },
  ],
};
const manifestText = JSON.stringify(manifest, null, 2);
const document = (
  kind,
) => `<!doctype html><html lang="en"><meta charset="utf-8">
<title>${kind} ${marker}</title><body><h1>${kind} ${marker}</h1>
<button id="check">Check ${kind.toLowerCase()}</button><output id="result">Ready</output>
<script src="${kind.toLowerCase()}.js"></script></body></html>`;
await Promise.all([
  writeFile(join(extensionRoot, "manifest.json"), manifestText),
  writeFile(
    join(extensionRoot, "content.js"),
    `document.documentElement.dataset.yomniExtensionAcceptance=${JSON.stringify(marker)};`,
  ),
  ...["Popup", "Options"].flatMap((kind) => [
    writeFile(
      join(extensionRoot, `${kind.toLowerCase()}.html`),
      document(kind),
    ),
    writeFile(
      join(extensionRoot, `${kind.toLowerCase()}.js`),
      `document.querySelector('#check').addEventListener('click',()=>{
        document.querySelector('#result').textContent=${JSON.stringify(`${kind} clicked ${marker}`)};
      });`,
    ),
  ]),
]);
const requests = [];
const server = createServer((request, response) => {
  requests.push(request.url);
  if (request.url === "/favicon.ico") {
    response.writeHead(204).end();
    return;
  }
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  response.end(
    `<!doctype html><title>Local extension acceptance</title><h1>${marker}</h1>`,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;
const results = {
  artifacts,
  profile,
  extensionRoot,
  extensionName,
  marker,
  simulated: [
    "dialog.showOpenDialog: choose only the known unpacked fixture directory",
  ],
  notCovered: [
    "Web Store/CRX downloads",
    "third-party extension API compatibility",
  ],
  screenshots: [],
  exits: [],
  pageErrors: [],
  consoleErrors: [],
};
const step = (message) =>
  appendFileSync(
    join(artifacts, "steps.log"),
    `${new Date().toISOString()} ${message}\n`,
  );
let application, page, browser, failure;
const watched = new WeakSet();
const watch = (target) => {
  if (watched.has(target)) return;
  watched.add(target);
  target.on("pageerror", (error) =>
    results.pageErrors.push({ url: target.url(), message: error.message }),
  );
  target.on("console", (message) => {
    if (message.type() === "error")
      results.consoleErrors.push({ url: target.url(), text: message.text() });
  });
};
async function capture(name, target = page) {
  await target.waitForTimeout(300);
  const path = join(artifacts, `${name}.png`);
  await target.screenshot({ path });
  results.screenshots.push(path);
}
async function launch(phase) {
  const env = {
    ...process.env,
    YOMNI_TEST_DATA: profile,
    YOMNI_DATA_DIR: profile,
    ELECTRON_RENDERER_URL: "",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.YOMNI_PLUGINS_DIR;
  delete env.YOMNI_TRUSTED_CORE_PLUGINS_DIR;
  step(`${phase}: launch production bootstrap`);
  application = await electron.launch({
    args: [join(desktop, "tests/desktop/bootstrap.mjs")],
    cwd: desktop,
    env,
    timeout: 60000,
  });
  for (const stream of [
    application.process().stdout,
    application.process().stderr,
  ])
    stream?.on("data", (chunk) =>
      appendFileSync(join(artifacts, "native.log"), chunk),
    );
  application.context().on("page", watch);
  application.context().pages().forEach(watch);
  page = await workbenchPage(application);
  await prepareAccount(page);
  await expect(page.locator(".application-layout")).toBeVisible({
    timeout: 60000,
  });
  const catalog = await nativeServiceCall(page, "pluginCatalog", "list");
  await writeFile(
    join(artifacts, `${phase}-plugins.json`),
    JSON.stringify(catalog, null, 2),
  );
  assert.deepEqual(catalog.errors, []);
  await openBrowser();
}
async function openBrowser() {
  browser = page.locator(".browser-panel").filter({ visible: true });
  if (await browser.isVisible()) return;
  const descriptors = await nativeServiceCall(page, "pluginCatalog", "ui");
  const descriptor = descriptors.find(
    (item) => item.id === "yomni.browser.preview",
  );
  assert(descriptor?.launcher, "The actual Browser launcher must be declared");
  const names = [
    descriptor.launcher.title,
    ...Object.values(descriptor.launcher.locales ?? {}).map(
      (value) => value.title,
    ),
  ].filter(Boolean);
  const name = new RegExp(
    `^(?:${names.map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})$`,
  );
  const toggle = page.getByRole("button", {
    name: /^(Toggle sidebar panel|切换侧栏)$/,
  });
  if ((await toggle.getAttribute("aria-pressed")) !== "true")
    await toggle.click();
  const right = page.locator('.panel-pane[data-region="right"]').first();
  const launcher = right
    .locator(".yomni-panel-dock-launcher-item")
    .getByText(name);
  if (await launcher.isVisible()) await launcher.click();
  else {
    await right.getByRole("button", { name: /^(New panel|新建面板)$/ }).click();
    let menu;
    await expect
      .poll(
        async () => {
          menu = application
            .windows()
            .find(
              (candidate) =>
                candidate.url().startsWith("yomni-application:") &&
                new URL(candidate.url()).pathname.endsWith("/menu.html"),
            );
          return (
            !!menu && (await menu.getByRole("menuitem", { name }).isVisible())
          );
        },
        { timeout: 15000 },
      )
      .toBe(true);
    await menu.getByRole("menuitem", { name }).click();
  }
  await expect(browser).toBeVisible({ timeout: 30000 });
}
async function nativeState() {
  return application.evaluate(
    async ({ webContents }, { origin, extensionName }) => {
      const guest = webContents.getAllWebContents().find((contents) => {
        try {
          return new URL(contents.getURL()).origin === origin;
        } catch {
          return false;
        }
      });
      if (!guest) return { guest: null, loaded: [], marker: null };
      const loaded = guest.session.extensions
        .getAllExtensions()
        .filter((extension) => extension.name === extensionName)
        .map((extension) => ({
          id: extension.id,
          name: extension.name,
          path: extension.path,
        }));
      return {
        guest: guest.id,
        loaded,
        marker: await guest.executeJavaScript(
          "document.documentElement.dataset.yomniExtensionAcceptance ?? ''",
        ),
      };
    },
    { origin, extensionName },
  );
}
async function navigate(phase, expectedMarker) {
  const address = browser.getByPlaceholder(
    /^(Enter a URL or search|输入网址或搜索)$/,
  );
  await address.fill(`${origin}/?phase=${phase}`);
  await address.press("Enter");
  await expect
    .poll(async () => (await nativeState()).marker, { timeout: 30000 })
    .toBe(expectedMarker);
  step(`${phase}: real local page and content-script state verified`);
}
async function extensionMenu() {
  const button = browser.getByRole("button", { name: /^(Extensions|扩展)$/ });
  if ((await button.getAttribute("aria-expanded")) !== "true")
    await button.click();
  const menu = page.locator(".browser-extensions-popover");
  await expect(menu).toBeVisible();
  return menu;
}
async function openManager() {
  const manager = page.locator(".browser-extension-manager");
  if (!(await manager.isVisible())) {
    const menu = await extensionMenu();
    await menu
      .getByRole("button", { name: /^(Manage extensions|管理扩展程序)$/ })
      .click();
  }
  await expect(manager).toBeVisible();
  return manager;
}
async function backToBrowser() {
  await page
    .locator(".browser-extension-manager")
    .getByRole("button", {
      name: /^(Back to browser|返回浏览器)$/,
    })
    .click();
}
async function extensionWindow(id, kind) {
  const pathname = `/${kind.toLowerCase()}.html`;
  let target;
  await expect
    .poll(
      () => {
        target = application.windows().find((candidate) => {
          try {
            const url = new URL(candidate.url());
            return (
              url.protocol === "chrome-extension:" &&
              url.hostname === id &&
              url.pathname === pathname
            );
          } catch {
            return false;
          }
        });
        return !!target;
      },
      { timeout: 15000 },
    )
    .toBe(true);
  watch(target);
  await expect(
    target.getByRole("heading", { name: `${kind} ${marker}` }),
  ).toBeVisible();
  await target
    .getByRole("button", { name: `Check ${kind.toLowerCase()}` })
    .click();
  await expect(target.locator("#result")).toHaveText(
    `${kind} clicked ${marker}`,
  );
  await capture(kind.toLowerCase(), target);
  await application.evaluate(
    ({ BrowserWindow }, { id, pathname }) => {
      const window = BrowserWindow.getAllWindows().find((candidate) => {
        const url = new URL(candidate.webContents.getURL());
        return (
          url.protocol === "chrome-extension:" &&
          url.hostname === id &&
          url.pathname === pathname
        );
      });
      if (!window)
        throw new Error("Extension window closed before the close check");
      window.close();
    },
    { id, pathname },
  );
  await expect.poll(() => target.isClosed()).toBe(true);
  await page.bringToFront();
}
async function publicQuit(phase) {
  const process = application.process();
  assert.equal(
    process.exitCode,
    null,
    "Production app must still be running before public quit",
  );
  let timer;
  const started = Date.now();
  const exited = new Promise((done) =>
    process.once("exit", (code, signal) => done({ code, signal })),
  );
  step(`${phase}: public application.quit`);
  void nativeServiceCall(page, "application", "quit").catch(() => {});
  try {
    const exit = await Promise.race([
      exited,
      new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error("Public quit did not finish within 20 seconds")),
          20000,
        );
      }),
    ]);
    results.exits.push({ phase, ...exit, ms: Date.now() - started });
    assert.equal(exit.code, 0);
    assert.equal(exit.signal, null);
    application = undefined;
    page = undefined;
  } finally {
    clearTimeout(timer);
  }
}
try {
  await launch("initial");
  await navigate("before-install", "");
  let manager = await openManager();
  await application.evaluate(({ dialog }, directory) => {
    globalThis.__extensionPicker = {
      original: dialog.showOpenDialog,
      calls: 0,
    };
    dialog.showOpenDialog = async (...args) => {
      if (!args.at(-1)?.properties?.includes("openDirectory"))
        throw new Error(
          "This acceptance only simulates choosing the unpacked extension directory",
        );
      globalThis.__extensionPicker.calls++;
      return { canceled: false, filePaths: [directory] };
    };
  }, extensionRoot);
  const initiatingWindow = await application.browserWindow(page);
  await initiatingWindow.evaluate((window) => {
    window.show();
    window.focus();
  });
  await expect
    .poll(() => initiatingWindow.evaluate((window) => window.isFocused()))
    .toBe(true);
  await manager
    .getByRole("button", { name: /^(Load unpacked|加载解压扩展)$/ })
    .click();
  const installDialog = page.getByRole("dialog", {
    name: /^(Install browser extension|安装浏览器扩展)$/,
  });
  await expect(installDialog).toBeVisible({ timeout: 15000 });
  await expect(installDialog).toContainText(extensionName);
  await installDialog.locator('button[type="submit"]').click();
  await expect(installDialog).toHaveCount(0);
  const card = () =>
    page.locator(".browser-extension-card").filter({ hasText: extensionName });
  await expect(card()).toBeVisible({ timeout: 30000 });
  results.pickerCalls = await application.evaluate(({ dialog }) => {
    const picker = globalThis.__extensionPicker;
    dialog.showOpenDialog = picker.original;
    delete globalThis.__extensionPicker;
    return picker.calls;
  });
  assert.equal(results.pickerCalls, 1);
  await expect.poll(async () => (await nativeState()).loaded.length).toBe(1);
  const installed = (await nativeState()).loaded[0];
  assert.notEqual(
    resolve(installed.path).toLowerCase(),
    extensionRoot.toLowerCase(),
  );
  results.installed = installed;
  await navigate("installed", marker);
  await capture("01-installed-manager");

  await backToBrowser();
  let menu = await extensionMenu();
  let row = menu
    .locator(".browser-extensions-menu-row")
    .filter({ hasText: extensionName });
  const pinButton = row.locator(".browser-extension-pin");
  if ((await pinButton.getAttribute("aria-pressed")) === "true") {
    await pinButton.click();
    await expect(pinButton).toHaveAttribute("aria-pressed", "false");
  }
  await pinButton.click();
  await expect(pinButton).toHaveAttribute("aria-pressed", "true");
  await browser.getByRole("button", { name: /^(Extensions|扩展)$/ }).click();
  const pinned = browser
    .locator(".browser-toolbar")
    .getByRole("button", { name: extensionName, exact: true });
  await expect(pinned).toBeVisible();
  await pinned.click();
  await extensionWindow(installed.id, "Popup");
  manager = await openManager();
  await card()
    .getByRole("button", { name: /^(Details|详情)$/ })
    .click();
  await manager
    .getByRole("button", { name: /^(Extension options|扩展选项)$/ })
    .click();
  await extensionWindow(installed.id, "Options");
  results.popup = true;
  results.options = true;

  const enabled = manager.getByRole("switch", {
    name: extensionName,
    exact: true,
  });
  await enabled.click();
  await expect(enabled).toHaveAttribute("aria-checked", "false");
  await expect.poll(async () => (await nativeState()).loaded.length).toBe(0);
  await navigate("disabled", "");
  await enabled.click();
  await expect(enabled).toHaveAttribute("aria-checked", "true");
  await expect
    .poll(async () => (await nativeState()).loaded[0]?.id)
    .toBe(installed.id);
  await navigate("enabled", marker);
  results.disableEnable = true;
  const observedSession = await application.evaluateHandle(
    ({ webContents }, origin) => {
      const guest = webContents.getAllWebContents().find((contents) => {
        try {
          return new URL(contents.getURL()).origin === origin;
        } catch {
          return false;
        }
      });
      if (!guest) throw new Error("Expected the actual browser guest session");
      return guest.session;
    },
    origin,
  );
  const setBrowserEnabled = async (enabled) => {
    const id = "yomni.browser";
    const prepared = await nativeServiceCall(
      page,
      "pluginManagement",
      "prepareEnable",
      { id, enabled },
    );
    await nativeServiceCall(page, "pluginManagement", "setEnabled", {
      id,
      enabled,
      ...(prepared?.token ? { token: prepared.token } : {}),
    });
  };
  await setBrowserEnabled(false);
  await expect
    .poll(() =>
      observedSession.evaluate(
        (session) => session.extensions.getAllExtensions().length,
      ),
    )
    .toBe(0);
  await setBrowserEnabled(true);
  await openBrowser();
  await navigate("plugin-reenabled", marker);
  await expect
    .poll(() =>
      observedSession.evaluate((session) =>
        session.extensions.getAllExtensions().map((extension) => extension.id),
      ),
    )
    .toEqual([installed.id]);
  results.pluginDisableEnable = {
    nativeUnloaded: true,
    restoredId: installed.id,
    contentScriptRestored: true,
  };
  await observedSession.dispose();
  await publicQuit("before-restart");

  await launch("restored");
  await navigate("restored", marker);
  await expect
    .poll(async () => (await nativeState()).loaded[0]?.id)
    .toBe(installed.id);
  menu = await extensionMenu();
  row = menu
    .locator(".browser-extensions-menu-row")
    .filter({ hasText: extensionName });
  await expect(row.locator(".browser-extension-pin")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await menu
    .getByRole("button", { name: /^(Manage extensions|管理扩展程序)$/ })
    .click();
  manager = page.locator(".browser-extension-manager");
  await expect(
    card().getByRole("switch", { name: extensionName, exact: true }),
  ).toHaveAttribute("aria-checked", "true");
  results.restartRestored = { id: installed.id, enabled: true, pinned: true };
  await capture("02-restored-manager");

  await card()
    .getByRole("button", { name: /^(Remove|移除)$/ })
    .click();
  const removeDialog = page.getByRole("dialog", {
    name: /^(Remove extension\?|移除扩展[？?])$/,
  });
  await expect(removeDialog).toBeVisible();
  await expect(removeDialog).toContainText(extensionName);
  await removeDialog.locator('button[type="submit"]').click();
  await expect(card()).toHaveCount(0);
  await expect.poll(async () => (await nativeState()).loaded.length).toBe(0);
  await navigate("removed", "");
  assert.equal(
    await readFile(join(extensionRoot, "manifest.json"), "utf8"),
    manifestText,
  );
  await access(join(extensionRoot, "content.js"));
  await assert.rejects(access(installed.path), { code: "ENOENT" });
  results.removed = true;
  results.userSourcePreserved = true;
  await capture("03-removed-manager");
  await publicQuit("final");
  assert.deepEqual(results.pageErrors, []);
  results.functionalChecksPassed = true;
} catch (error) {
  failure = error;
  results.error = String(error.stack ?? error);
  if (page && !page.isClosed()) {
    await capture("failure").catch(() => {});
    await page
      .locator("body")
      .innerText()
      .then((text) => writeFile(join(artifacts, "page.txt"), text))
      .catch(() => {});
  }
} finally {
  if (application && application.process().exitCode === null) {
    try {
      await publicQuit("failure-cleanup");
    } catch (error) {
      results.cleanupError = String(error);
      failure ??= error;
      // Harness-only cleanup after a failed quit is never counted as successful product exit.
      const child = application.process();
      if (process.platform === "win32") {
        try {
          execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
            windowsHide: true,
            stdio: "ignore",
          });
        } catch (error) {
          results.forcedCleanupError = String(error);
        }
      } else child.kill("SIGKILL");
      results.forcedCleanup = true;
    }
  }
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  results.requests = requests;
  results.ok = !failure;
  await writeFile(
    join(artifacts, "results.json"),
    JSON.stringify(results, null, 2),
  );
  console.log(
    JSON.stringify(
      { artifacts, ok: results.ok, exits: results.exits, error: results.error },
      null,
      2,
    ),
  );
}
if (failure) throw failure;
