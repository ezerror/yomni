import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { localAuthFixture } from "./local-auth-fixture.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";
import {
  nativeContributionCall,
  prepareAccount,
  workbenchPage,
} from "./native-services.mjs";

const host = resolve(import.meta.dirname, "../..");
const artifacts = join(
  host,
  "artifacts/desktop",
  "named-panel-slots-" + Date.now(),
);
const data = join(artifacts, "profile");
const project = join(artifacts, "project");
const codexHome = join(artifacts, "codex-home");
await mkdir(data, { recursive: true });
await mkdir(project);
await mkdir(codexHome);
await writeFile(
  join(codexHome, "config.toml"),
  'cli_auth_credentials_store = "ephemeral"\n',
);
const plugins = await prepareBundledPlugins();
const auth = await localAuthFixture();
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].config = auth.config;
const configPath = join(artifacts, "config.yml");
await writeFile(configPath, stringify(config));
let pageLoads = 0;
const server = createServer((req, res) => {
  if (req.url === "/panels") pageLoads++;
  res.writeHead(200, {
    "Content-Type": "text/html",
    "Cache-Control": "no-store",
  });
  res.end(
    '<title>Named panel check</title><h1>Loaded in the browser panel</h1><label>Unsubmitted draft <input id="draft"></label>',
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/panels`;
let app, page;
const report = { checks: [], errors: [] };
try {
  const env = {
    ...process.env,
    YOMNI_TEST_DATA: data,
    YOMNI_DATA_DIR: data,
    YOMNI_DEFAULT_CONFIG: configPath,
    YOMNI_PLUGINS_DIR: plugins,
    YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
    ELECTRON_RENDERER_URL: "",
  };
  const excluded = new Set([
    "ELECTRON_RUN_AS_NODE",
    "YOMNI_CONFIG",
    "YOMNI_DEV_BRIDGE_DIR",
    "CODEX_HOME",
    "CODEX_SQLITE_HOME",
    "CODEX_API_KEY",
    "CODEX_ACCESS_TOKEN",
    "OPENAI_API_KEY",
  ]);
  for (const key of Object.keys(env))
    if (excluded.has(key.toUpperCase())) delete env[key];
  env.CODEX_HOME = codexHome;
  app = await electron.launch({
    args: [join(host, "tests/desktop/bootstrap.mjs")],
    cwd: host,
    env,
  });
  page = await workbenchPage(app);
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => report.errors.push(error.message));
  await prepareAccount(page, auth.credentials);
  await expect(page.locator(".composer textarea").first()).toBeVisible({
    timeout: 60000,
  });
  const call = (alias, method, input) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  for (const [slot, required] of [
    [
      "yomni.app-conversations.panels",
      ["yomni.browser.preview", "yomni.terminal.panel"],
    ],
    [
      "yomni.app-conversations.sidebar-footer",
      ["yomni.user-accounts.account-menu"],
    ],
    ["yomni.composer.controls", ["yomni.voice-input.microphone"]],
    [
      "yomni.app-conversations.composer-environment",
      ["yomni.worktrees.environment"],
    ],
  ]) {
    const { contributions } = await call("pluginCatalog", "slotCatalog", {
      slot,
      version: 1,
    });
    const ids = contributions.map((item) => item.id);
    expect(ids, slot).toEqual(expect.arrayContaining(required));
    expect(new Set(ids).size, slot).toBe(ids.length);
  }
  const account = page.getByRole("button", {
    name: /^(账户菜单|Account menu)$/,
  });
  await expect(account).toHaveCount(1);
  await account.click();
  await expect(
    page.getByRole("menuitem", { name: /^(设置|Settings)(?:\s|$)/ }).first(),
  ).toBeVisible();
  await page.screenshot({
    path: join(artifacts, "sidebar-menu.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  report.checks.push(
    "Canonical catalogs resolve all four owners and the sidebar account menu opens once.",
  );
  await call("projectOperations", "importDirectory", {
    path: project,
    displayName: "Panel fixture",
  });
  const projectId = (await call("projects", "snapshot")).snapshot.activeId;
  const session = await call("workflowWrite", "create", { args: [projectId] });
  await call("workflowWrite", "update", {
    args: [session.id, { title: "Panel fixture conversation" }],
  });
  await page
    .getByText("Panel fixture conversation", { exact: true })
    .last()
    .click();
  await resizeNativeWorkbench(app, page, 1400, 850);
  async function showRegion(region, toggleName, itemName) {
    const toggle = page.getByRole("button", { name: toggleName });
    if ((await toggle.getAttribute("aria-pressed")) !== "true")
      await toggle.click();
    const pane = page.locator(`.panel-pane[data-region="${region}"]`).first();
    await expect(pane).toBeVisible();
    if (!(await pane.getByRole("tab", { name: itemName }).count())) {
      const launcher = pane
        .locator(".yomni-panel-dock-launcher-item")
        .filter({ hasText: itemName });
      if (await launcher.isVisible()) await launcher.click();
      else {
        await pane
          .getByRole("button", { name: /^(New panel|新建面板)$/ })
          .click();
        let menu;
        await expect
          .poll(async () => {
            menu = app
              .windows()
              .find(
                (candidate) =>
                  candidate.url().startsWith("yomni-application:") &&
                  new URL(candidate.url()).pathname.endsWith("/menu.html"),
              );
            return (
              !!menu &&
              (await menu.getByRole("menuitem", { name: itemName }).isVisible())
            );
          })
          .toBe(true);
        await menu.getByRole("menuitem", { name: itemName }).click();
      }
    }
    return pane;
  }
  const right = await showRegion(
    "right",
    /^(Toggle sidebar panel|切换侧栏)$/,
    /^(Browser|浏览器)(?:\s+\d+)?$/,
  );
  const address = page
    .getByPlaceholder(/^(Enter a URL or search|输入网址或搜索)$/)
    .first();
  await expect(address).toBeVisible({ timeout: 30000 });
  await address.fill(url);
  await address.press("Enter");
  const loaded = () =>
    app.evaluate(
      ({ webContents }, url) =>
        webContents.getAllWebContents().some((item) => item.getURL() === url),
      url,
    );
  await expect.poll(loaded, { timeout: 20000 }).toBe(true);
  const bottom = await showRegion(
    "bottom",
    /^(Toggle terminal drawer|切换底栏)$/,
    /^(Terminal|终端)(?:\s+\d+)?$/,
  );
  const terminal = page.locator(".terminal-shell .xterm-screen").first();
  await expect(terminal).toBeVisible({ timeout: 30000 });
  const proof = join(project, "terminal.txt");
  const input = page.locator(".xterm-helper-textarea").first();
  await input.pressSequentially(
    `echo NAMED_PANEL_OK > '${proof.replaceAll("'", "''")}'`,
    { delay: 7 },
  );
  await input.press("Enter");
  await expect
    .poll(
      async () => {
        const data = await readFile(proof).catch(() => Buffer.alloc(0));
        return ["utf8", "utf16le"].some((enc) =>
          data.toString(enc).includes("NAMED_PANEL_OK"),
        );
      },
      { timeout: 30000 },
    )
    .toBe(true);
  await page.screenshot({
    path: join(artifacts, "browser-and-terminal.png"),
    animations: "disabled",
  });
  report.checks.push(
    "Native browser loaded a local page and the terminal wrote its command output.",
  );

  const browserGuest = (expression) =>
    app.evaluate(
      ({ webContents }, { url, expression }) => {
        const contents = webContents
          .getAllWebContents()
          .find((item) => item.getURL() === url);
        if (!contents) throw new Error("The panel fixture guest is missing");
        return expression
          ? contents.executeJavaScript(expression)
          : contents.id;
      },
      { url, expression },
    );
  const guestId = await browserGuest();
  await browserGuest('document.querySelector("#draft").value = "Test draft"');
  const guestSurface = () =>
    page.evaluate((id) => {
      for (const view of document.querySelectorAll("webview")) {
        try {
          if (view.getWebContentsId() !== id) continue;
          return {
            hidden: view.getAttribute("aria-hidden") === "true",
            inert: view.inert,
            pointerEvents: view.style.pointerEvents,
            width: view.getBoundingClientRect().width,
          };
        } catch {
          // Unattached webviews cannot report an ID yet.
        }
      }
    }, guestId);
  const terminalScreen = await terminal.elementHandle();
  const rightRegion = page.locator(".panel-region-right");
  await resizeNativeWorkbench(app, page, 840, 850);
  await expect(rightRegion).toHaveAttribute("data-hidden", "true");
  const hiddenGuest = { hidden: true, inert: true, pointerEvents: "none" };
  await expect.poll(guestSurface).toMatchObject(hiddenGuest);
  await page
    .getByRole("button", { name: /^(Toggle sidebar panel|切换侧栏)$/ })
    .click();
  await expect
    .poll(async () => (await guestSurface())?.width ?? 0)
    .toBeGreaterThan(500);
  await expect
    .poll(guestSurface)
    .toMatchObject({ hidden: false, inert: false });
  expect(await browserGuest()).toBe(guestId);
  expect(await browserGuest('document.querySelector("#draft").value')).toBe(
    "Test draft",
  );
  await page.screenshot({
    path: join(artifacts, "narrow-browser-retained.png"),
    animations: "disabled",
  });
  await page
    .getByRole("button", { name: /^(Toggle terminal drawer|切换底栏)$/ })
    .click();
  await expect.poll(guestSurface).toMatchObject(hiddenGuest);
  await expect(terminal).toBeVisible();
  expect(
    await terminal.evaluate(
      (element, original) => element === original,
      terminalScreen,
    ),
  ).toBe(true);
  const resumed = join(project, "terminal-resumed.txt");
  await input.pressSequentially(
    `echo TERMINAL_RESUMED > '${resumed.replaceAll("'", "''")}'`,
    { delay: 7 },
  );
  await input.press("Enter");
  await expect
    .poll(async () => {
      const bytes = await readFile(resumed).catch(() => Buffer.alloc(0));
      return ["utf8", "utf16le"].some((encoding) =>
        bytes.toString(encoding).includes("TERMINAL_RESUMED"),
      );
    })
    .toBe(true);
  await resizeNativeWorkbench(app, page, 1400, 850);
  await expect
    .poll(guestSurface)
    .toMatchObject({ hidden: false, inert: false });
  expect(await browserGuest()).toBe(guestId);
  expect(pageLoads).toBe(1);
  report.checks.push(
    "At 840px the browser and terminal can trade the workspace without reloading the page or remounting xterm; the terminal still accepts commands.",
  );
  await page.reload();
  await page
    .getByText("Panel fixture conversation", { exact: true })
    .last()
    .click();
  for (const pane of [right, bottom]) {
    await expect(pane.getByRole("tab").first()).toBeVisible({ timeout: 30000 });
    const reopen = pane.getByRole("button", {
      name: /^(Reopen panel|重新打开面板)$/,
    });
    if (await reopen.isVisible()) await reopen.click();
  }
  await expect(address).toBeVisible({ timeout: 30000 });
  await expect(terminal).toBeVisible({ timeout: 30000 });
  await page.screenshot({
    path: join(artifacts, "restored.png"),
    animations: "disabled",
  });
  report.checks.push(
    "Both saved panel tabs are available when the same conversation is selected after reload.",
  );
  expect(report.errors).toEqual([]);
} catch (error) {
  report.failure = String(error.stack);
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
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(report, null, 2),
  );
  console.log(artifacts, report);
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {});
  await new Promise((done) => server.close(done));
  await auth.close();
}
