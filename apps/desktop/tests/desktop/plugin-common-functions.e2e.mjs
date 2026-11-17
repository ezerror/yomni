import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import {
  nativeServiceCall,
  prepareAccount,
  workbenchPage,
} from "./native-services.mjs";

const artifacts = resolve("artifacts/desktop", `plugin-common-${Date.now()}`);
const profile = join(artifacts, "profile");
const projectPath = join(artifacts, "project");
await mkdir(profile, { recursive: true });
await mkdir(projectPath, { recursive: true });
const marker = `YOMNI_COMMON_${randomUUID().replaceAll("-", "")}`;
const original = `# Native common functions\n\nOriginal ${marker}\n`;
const edited = `${original}\nSaved from the actual file editor ${marker}\n`;
const readme = join(projectPath, "README.md");
await writeFile(readme, original);
const requests = [];
const server = createServer((request, response) => {
  requests.push(request.url);
  if (request.url === "/favicon.ico") {
    response.writeHead(204).end();
    return;
  }
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  response.end(`<!doctype html><title>Local ${marker}</title>
    <h1>Local browser acceptance</h1><button id="confirm">Confirm local page</button>
    <output id="result">Waiting</output><script>
    document.querySelector('#confirm').onclick=()=>{
      document.title='Clicked ${marker}';
      document.querySelector('#result').textContent='Clicked ${marker}';
    };</script>`);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const localUrl = `http://127.0.0.1:${server.address().port}/`;
const pageErrors = [],
  consoleErrors = [],
  failedResources = [],
  screenshots = [];
const watched = new WeakSet();
const results = { artifacts, profile, projectPath, marker, settings: [] };
let app, page, mainPid, failure;
const step = (message) =>
  appendFileSync(
    join(artifacts, "steps.log"),
    `${new Date().toISOString()} ${message}\n`,
  );
const watch = (target) => {
  if (watched.has(target)) return;
  watched.add(target);
  target.on("pageerror", (error) =>
    pageErrors.push({ url: target.url(), message: error.message }),
  );
  target.on("console", (message) => {
    if (message.type() === "error")
      consoleErrors.push({ url: target.url(), text: message.text() });
  });
  target.on("response", (response) => {
    if (response.status() >= 400)
      failedResources.push({ url: response.url(), status: response.status() });
  });
  target.on("requestfailed", (request) =>
    failedResources.push({
      url: request.url(),
      error: request.failure()?.errorText,
    }),
  );
};
const call = async (alias, method, input = {}) => {
  step(`${alias}.${method}`);
  return nativeServiceCall(page, alias, method, input);
};
const labels = (descriptor) => {
  const names = [
    descriptor.title,
    ...Object.values(descriptor.locales ?? {}).map((value) => value.title),
  ].filter(Boolean);
  return new RegExp(
    `^(?:${names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})$`,
  );
};
const capture = async (name) => {
  await page.waitForTimeout(300);
  const png = await app.evaluate(async ({ BrowserWindow, desktopCapturer }) => {
    const window = BrowserWindow.getAllWindows().find(
      (window) =>
        window.webContents.getURL().startsWith("yomni-application:") &&
        window.webContents.getURL().endsWith("/index.html"),
    );
    if (!window) throw new Error("Acceptance window unavailable");
    const [width, height] = window.getSize();
    const sources = await desktopCapturer.getSources({
      types: ["window"],
      thumbnailSize: { width, height },
    });
    const source = sources.find(
      (source) => source.id === window.getMediaSourceId(),
    );
    if (!source || source.thumbnail.isEmpty())
      throw new Error("Window screenshot unavailable");
    return source.thumbnail.toPNG().toString("base64");
  });
  const path = join(artifacts, `${name}.png`);
  await writeFile(path, Buffer.from(png, "base64"));
  screenshots.push(path);
};
try {
  const env = {
    ...process.env,
    YOMNI_TEST_DATA: profile,
    YOMNI_DATA_DIR: profile,
    YOMNI_STARTUP_PROFILE: "1",
    ELECTRON_RENDERER_URL: "",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.YOMNI_PLUGINS_DIR;
  delete env.YOMNI_TRUSTED_CORE_PLUGINS_DIR;
  step("launch production bootstrap");
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env,
    timeout: 60000,
  });
  mainPid = app.process().pid;
  app
    .process()
    .stdout?.on("data", (chunk) =>
      appendFileSync(join(artifacts, "native.log"), chunk),
    );
  app
    .process()
    .stderr?.on("data", (chunk) =>
      appendFileSync(join(artifacts, "native.log"), chunk),
    );
  app.context().on("page", watch);
  app.context().pages().forEach(watch);
  page = await workbenchPage(app);
  await prepareAccount(page);
  await expect(page.locator(".application-layout")).toBeVisible({
    timeout: 60000,
  });
  const catalog = await call("pluginCatalog", "list");
  await writeFile(
    join(artifacts, "plugins.json"),
    JSON.stringify(catalog, null, 2),
  );
  assert.deepEqual(catalog.errors, []);

  const importedName = `Common project ${marker.slice(-6)}`;
  const renamedName = `Renamed ${marker.slice(-6)}`;
  await call("projectOperations", "importDirectory", {
    path: projectPath,
    displayName: importedName,
  });
  const projects = await call("projects", "list");
  const project = projects.items.find(
    (item) => item.path.toLowerCase() === projectPath.toLowerCase(),
  );
  assert(project, "Imported project should be in the public catalog");
  await call("projectOperations", "select", { id: project.id });
  await expect(
    page.locator(".project-select").filter({ hasText: importedName }),
  ).toBeVisible();
  await call("projectOperations", "rename", {
    id: project.id,
    name: renamedName,
  });
  const projectButton = page
    .locator(".project-select")
    .filter({ hasText: renamedName });
  await expect(projectButton).toBeVisible();
  await projectButton.click();
  await expect(projectButton).toHaveAttribute("aria-current", "true");
  results.project = {
    id: project.id,
    importedName,
    renamedName,
    uiSynchronized: true,
  };
  await capture("01-project");

  const descriptors = await call("pluginCatalog", "ui");
  const sidebarToggle = page
    .locator(".topbar")
    .getByRole("button", { name: /^(Toggle sidebar panel|切换侧栏)$/ });
  if ((await sidebarToggle.getAttribute("aria-pressed")) !== "true")
    await sidebarToggle.click();
  const openPanel = async (id) => {
    const descriptor = descriptors.find((item) => item.id === id);
    assert(descriptor?.launcher, `Panel launcher missing: ${id}`);
    const name = labels(descriptor.launcher);
    const right = page.locator('.panel-pane[data-region="right"]').first();
    const welcome = right
      .locator(".yomni-panel-dock-launcher-item")
      .getByText(name);
    if (await welcome.isVisible()) await welcome.click();
    else {
      await right
        .getByRole("button", { name: /^(New panel|新建面板)$/ })
        .click();
      let menu;
      await expect
        .poll(
          async () => {
            menu = app
              .context()
              .pages()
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
    step(`opened panel ${id}`);
  };

  await openPanel("yomni.file-manager.panel");
  const files = page.locator(".file-manager-root");
  await expect(files).toBeVisible({ timeout: 30000 });
  await files.getByRole("treeitem", { name: "README.md", exact: true }).click();
  await expect(files.locator(".file-pane:not([inert])")).toContainText(
    `Original ${marker}`,
  );
  const source = files.getByRole("button", {
    name: /^(View source|查看源代码)$/,
  });
  if (await source.isVisible()) await source.click();
  const editor = files
    .locator(".file-pane:not([inert]) .editor-host")
    .getByRole("textbox");
  await expect(editor).toBeVisible();
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(
    `\nSaved from the actual file editor ${marker}\n`,
  );
  await page.keyboard.press("ControlOrMeta+s");
  await expect
    .poll(() => readFile(readme, "utf8"), { timeout: 15000 })
    .toBe(edited);
  results.files = {
    read: true,
    savedThroughEditor: true,
    diskContent: await readFile(readme, "utf8"),
  };
  await capture("02-file-saved");

  const setContentEnabled = async (enabled) => {
    const id = "yomni.content";
    const preparation = await call("pluginManagement", "prepareEnable", {
      id,
      enabled,
    });
    await call("pluginManagement", "setEnabled", {
      id,
      enabled,
      ...(preparation?.token ? { token: preparation.token } : {}),
    });
    const catalog = await call("pluginCatalog", "list");
    assert.equal(
      catalog.plugins.find((plugin) => plugin.manifest.id === id)?.enabled,
      enabled,
    );
  };
  await setContentEnabled(false);
  await openPanel("yomni.terminal.panel");
  const terminal = page.locator(".xterm").filter({ visible: true });
  await expect(terminal).toBeVisible({ timeout: 30000 });
  await terminal.locator("textarea").focus();
  await page.keyboard.insertText(
    `Write-Output '${marker}_TERMINAL'; Write-Output $PSVersionTable.PSEdition`,
  );
  await page.keyboard.press("Enter");
  await expect(terminal.locator(".xterm-rows")).toContainText(
    `${marker}_TERMINAL`,
    { timeout: 20000 },
  );
  await expect(terminal.locator(".xterm-rows")).toContainText(/Desktop|Core/, {
    timeout: 20000,
  });
  results.terminal = {
    marker: `${marker}_TERMINAL`,
    output: await terminal.locator(".xterm-rows").innerText(),
  };
  await capture("03-powershell");

  await openPanel("yomni.browser.preview");
  const browser = page.locator(".browser-panel").filter({ visible: true });
  await expect(browser).toBeVisible({ timeout: 30000 });
  const address = browser.getByPlaceholder(
    /^(Enter a URL or search|输入网址或搜索)$/,
  );
  const addressInitiallyVisible = await address.isVisible();
  const compactLayout = await browser.evaluate((root) =>
    Object.fromEntries(
      [
        ".browser-toolbar",
        ".browser-address",
        ".browser-address-input",
        ".yomni-input-shell",
        ".browser-address input",
      ].map((selector) => {
        const node = root.querySelector(selector);
        if (!node) return [selector, null];
        const box = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return [
          selector,
          {
            className: node.className,
            box: { x: box.x, y: box.y, width: box.width, height: box.height },
            display: style.display,
            visibility: style.visibility,
            flex: style.flex,
            minWidth: style.minWidth,
          },
        ];
      }),
    ),
  );
  results.browser = { addressInitiallyVisible, compactLayout };
  assert.equal(
    addressInitiallyVisible,
    true,
    "Default browser panel must accept an address",
  );
  assert.ok(compactLayout[".browser-address input"].box.width > 200);
  assert.ok(
    await browser
      .locator(".browser-toolbar")
      .evaluate((node) => node.scrollWidth <= node.clientWidth),
  );
  await capture("04-browser-compact-address");
  await address.fill(localUrl);
  await address.press("Enter");
  let guest;
  await expect
    .poll(
      () => {
        guest = app
          .context()
          .pages()
          .find((candidate) => candidate.url().startsWith(localUrl));
        return Boolean(guest);
      },
      { timeout: 30000 },
    )
    .toBe(true);
  await guest.getByRole("button", { name: "Confirm local page" }).click();
  await expect(guest).toHaveTitle(`Clicked ${marker}`);
  Object.assign(results.browser, {
    url: localUrl,
    clicked: true,
    title: await guest.title(),
    requests,
  });
  await capture("04-browser-local");
  results.contentIndependence = {
    disabledDuringTerminalAndBrowser: true,
    terminalExecuted: true,
    browserNavigated: true,
  };
  await setContentEnabled(true);

  await page.getByRole("button", { name: /^(Account menu|账户菜单)$/ }).click();
  await page.getByRole("menuitem", { name: /^(Settings|设置)/ }).click();
  await expect(page.locator(".settings-nav")).toBeVisible();
  const settings = await call("pluginCatalog", "settings");
  for (const id of [
    "yomni.usage",
    "yomni.prompt-manager",
    "yomni.hooks",
    "yomni.terminal",
    "yomni.websearch",
  ]) {
    const descriptor = settings.find((item) => item.id === id && item.enabled);
    assert(descriptor, `Default settings unavailable: ${id}`);
    const previous = new Set(app.context().pages());
    await page
      .locator(".settings-nav")
      .getByRole("button", { name: labels(descriptor) })
      .click();
    let frontend;
    await expect
      .poll(
        () => {
          frontend = app
            .context()
            .pages()
            .find(
              (candidate) =>
                !previous.has(candidate) &&
                candidate.url().startsWith("yomni-plugin-ui:"),
            );
          return !!frontend;
        },
        { timeout: 30000 },
      )
      .toBe(true);
    await expect(frontend.locator("body")).not.toHaveText("", {
      timeout: 30000,
    });
    await expect
      .poll(async () => (await frontend.locator("body").innerText()).length)
      .toBeGreaterThan(50);
    const entry = {
      id,
      title: descriptor.title,
      url: frontend.url(),
      text: await frontend.locator("body").innerText(),
    };
    if (id === "yomni.usage") {
      await expect(frontend.locator(".usage-stats")).toContainText(
        /Total tokens|累计 Token/,
      );
      await expect(frontend.locator(".usage-stats")).toContainText(
        /Total requests|请求总数/,
      );
    }
    if (id === "yomni.hooks") {
      await frontend
        .getByRole("button", { name: /^(Add rule|添加规则)$/ })
        .first()
        .click();
      await frontend
        .getByRole("textbox", { name: /^(Rule name|规则名称)$/ })
        .fill(`Disabled acceptance ${marker}`);
      await frontend
        .getByRole("textbox", { name: /^(Command|命令)$/ })
        .fill("Write-Output 'not executed'");
      const enabled = frontend.getByRole("switch", {
        name: /^(Enable rule|启用规则)$/,
      });
      if ((await enabled.getAttribute("aria-checked")) === "true")
        await enabled.click();
      await frontend.getByRole("button", { name: /^(Save|保存)$/ }).click();
      await expect(frontend.locator("body")).toContainText(
        /Saved for the next event|已保存，下一次事件生效/,
      );
      await frontend
        .getByRole("button", { name: /^(Reload|重新加载)$/ })
        .click();
      await expect(
        frontend.getByRole("textbox", { name: /^(Rule name|规则名称)$/ }),
      ).toHaveValue(`Disabled acceptance ${marker}`);
      await expect(enabled).toHaveAttribute("aria-checked", "false");
      entry.disabledRuleSavedAndReloaded = true;
    }
    results.settings.push(entry);
    step(`settings ready ${id}`);
    await capture(`05-settings-${id.split(".").at(-1)}`);
  }
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: /^(Theme|主题设置)$/ })
    .click();
  for (const mode of ["dark", "light"]) {
    await page.getByRole("combobox", { name: /^(Mode|显示模式)$/ }).click();
    await page
      .getByRole("option", {
        name: mode === "dark" ? /^(Dark|深色)$/ : /^(Light|浅色)$/,
      })
      .click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
    await capture(`06-${mode}`);
  }
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()
      .find(
        (window) =>
          window.webContents.getURL().startsWith("yomni-application:") &&
          window.webContents.getURL().endsWith("/index.html"),
      )
      ?.setSize(860, 740);
  });
  await capture("07-narrow");
  results.themes = ["dark", "light"];
  results.narrow = [860, 740];
  assert.deepEqual(pageErrors, []);
  results.functionalChecksPassed = true;
} catch (error) {
  failure = error;
  if (page && !page.isClosed()) {
    await capture("failure").catch(() => {});
    await writeFile(
      join(artifacts, "page.txt"),
      await page.locator("body").innerText(),
    ).catch(() => {});
  }
  results.error = String(error.stack ?? error);
} finally {
  if (app && app.process().exitCode === null) {
    const started = Date.now();
    let timer;
    try {
      const exited = new Promise((done) =>
        app.process().once("exit", (code, signal) => done({ code, signal })),
      );
      if (!page || page.isClosed())
        throw new Error("Public application window unavailable for quit");
      void nativeServiceCall(page, "application", "quit").catch(() => {});
      const exit = await Promise.race([
        exited,
        new Promise((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error("Native application did not quit within 20 seconds"),
              ),
            20000,
          );
        }),
      ]);
      results.exit = { ...exit, ms: Date.now() - started };
    } catch (error) {
      results.exit = { error: String(error), ms: Date.now() - started };
      failure = failure
        ? new AggregateError([failure, error], "Acceptance and quit failed")
        : error;
      if (mainPid) {
        try {
          execFileSync("taskkill", ["/PID", String(mainPid), "/T", "/F"], {
            windowsHide: true,
            stdio: "ignore",
          });
        } catch {}
      }
    } finally {
      clearTimeout(timer);
    }
  }
  await new Promise((done) => server.close(done));
  Object.assign(results, {
    ok: !failure,
    screenshots,
    pageErrors,
    consoleErrors,
    failedResources,
  });
  await writeFile(
    join(artifacts, "results.json"),
    JSON.stringify(results, null, 2),
  );
  console.log(
    JSON.stringify(
      {
        artifacts,
        ok: results.ok,
        functionalChecksPassed: results.functionalChecksPassed,
        settings: results.settings.map((entry) => entry.id),
        exit: results.exit,
        pageErrors,
        consoleErrors,
        failedResources,
      },
      null,
      2,
    ),
  );
}
if (failure) throw failure;
