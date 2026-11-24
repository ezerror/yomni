import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { localAuthFixture } from "./local-auth-fixture.mjs";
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
await mkdir(data, { recursive: true });
await mkdir(project);
const plugins = await prepareBundledPlugins();
const auth = await localAuthFixture();
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].config = auth.config;
const configPath = join(artifacts, "config.yml");
await writeFile(configPath, stringify(config));
const server = createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end(
    "<title>Named panel check</title><h1>Loaded in the browser panel</h1>",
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
  for (const key of [
    "ELECTRON_RUN_AS_NODE",
    "YOMNI_CONFIG",
    "YOMNI_DEV_BRIDGE_DIR",
  ])
    delete env[key];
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
  await page.reload();
  await page.getByText("Panel fixture conversation", { exact: true }).last().click();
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
