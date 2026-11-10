import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdir, writeFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  prepareAccount,
  workbenchPage,
  nativeContributionCall,
  nativeServiceCall,
} from "./native-services.mjs";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";

const desktop = fileURLToPath(new URL("../../", import.meta.url));
const artifacts = join(
  desktop,
  "artifacts/desktop",
  `project-dialogs-${Date.now()}`,
);
const profile = join(artifacts, "profile");
const workspace = join(artifacts, "workspace");
const importedFolder = join(workspace, "Existing folder");
await mkdir(importedFolder, { recursive: true });
await mkdir(join(workspace, "Already exists"));
const plugins = await prepareBundledPlugins();
const bootstrap = join(artifacts, "bootstrap.mjs");
await writeFile(
  bootstrap,
  `import {app} from 'electron';\napp.setPath('userData',${JSON.stringify(profile)});\nawait import(${JSON.stringify(pathToFileURL(join(desktop, "out/main/index.js")).href)});\n`,
);
const env = {
  ...process.env,
  PAL_DATA_DIR: profile,
  PAL_DEFAULT_CONFIG: join(desktop, "config/default.yml"),
  PAL_PLUGINS_DIR: plugins,
  PAL_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.PAL_DEV_BRIDGE_DIR;
delete env.PAL_CONFIG;
const result = {
  artifacts,
  screenshots: [],
  checks: [],
  pageErrors: [],
  consoleErrors: [],
};
let app, page;
const capture = async (name) => {
  await page.waitForTimeout(450);
  const path = join(artifacts, `${name}.png`);
  await page.screenshot({ path, animations: "disabled" });
  result.screenshots.push(path);
};
const snapshot = async () =>
  (
    await nativeContributionCall(
      page,
      ["pal.app-shell.workspace"],
      "projects",
      "snapshot",
    )
  ).snapshot;
const setAppearance = async (locale, mode, width = 1180) => {
  await nativeServiceCall(page, "appearance", "setMode", { mode });
  await page.evaluate(
    ({ locale, mode }) => {
      localStorage.setItem("pal.locale", locale);
      const theme = JSON.parse(localStorage.getItem("pal.theme") || "{}");
      localStorage.setItem("pal.theme", JSON.stringify({ ...theme, mode }));
    },
    { locale, mode },
  );
  await page.setViewportSize({ width, height: 820 });
  await page.reload();
  await page
    .locator(".composer-project-trigger")
    .first()
    .waitFor({ state: "visible", timeout: 45000 });
  await expect(page.locator(".desktop-appearance").first()).toHaveAttribute(
    "data-theme",
    mode,
  );
};
const openCreate = async () => {
  const sidebar = page
    .locator('.project-picker button[aria-haspopup="dialog"]')
    .first();
  if (await sidebar.isVisible()) await sidebar.click();
  else {
    await page.locator(".composer-project-trigger").first().click();
    await page
      .locator(".composer-project-options")
      .getByRole("button", { name: /Add project|添加项目/ })
      .click();
  }
  await expect(page.locator(".project-create-dialog")).toBeVisible();
};
const picker = async (path) =>
  app.evaluate(({ dialog }, path) => {
    globalThis.__projectDialogOpenDialog ??= dialog.showOpenDialog;
    dialog.showOpenDialog = async () => ({
      canceled: !path,
      filePaths: path ? [path] : [],
    });
  }, path);
try {
  app = await electron.launch({
    args: [bootstrap],
    env,
    cwd: desktop,
    timeout: 60000,
  });
  page = await workbenchPage(app);
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => result.pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") result.consoleErrors.push(message.text());
  });
  await prepareAccount(page, {
    username: "project-preview",
    password: "isolated-project-preview-password",
    displayName: "Project preview",
  });
  await page
    .locator(".project-picker")
    .first()
    .waitFor({ state: "visible", timeout: 60000 });
  await setAppearance("en", "dark");
  await openCreate();
  const dialog = page.locator(".project-create-dialog");
  await expect(
    dialog.getByRole("button", { name: "New local project", exact: true }),
  ).toBeVisible();
  await capture("new-project-dark-en");
  await dialog
    .getByRole("button", { name: "New local project", exact: true })
    .click();
  await dialog
    .getByRole("textbox", { name: "Project name", exact: true })
    .fill("Project preview");
  await dialog
    .getByRole("textbox", { name: "Save location", exact: true })
    .fill(workspace);
  await picker(null);
  await dialog
    .getByRole("button", { name: "Choose folder", exact: true })
    .click();
  await expect(
    dialog.getByRole("textbox", { name: "Project name", exact: true }),
  ).toHaveValue("Project preview");
  await expect(
    dialog.getByRole("textbox", { name: "Save location", exact: true }),
  ).toHaveValue(workspace);
  await dialog.getByRole("button", { name: "Back", exact: true }).click();
  await dialog
    .getByRole("button", { name: "New local project", exact: true })
    .click();
  await expect(
    dialog.getByRole("textbox", { name: "Project name", exact: true }),
  ).toHaveValue("Project preview");
  result.checks.push("Folder-picker cancel and Back preserve local draft");
  await dialog
    .getByRole("textbox", { name: "Project name", exact: true })
    .fill("CON");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("valid folder name");
  await dialog
    .getByRole("textbox", { name: "Project name", exact: true })
    .fill("Already exists");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("already exists");
  await expect(
    dialog.getByRole("textbox", { name: "Project name", exact: true }),
  ).toHaveValue("Already exists");
  result.checks.push(
    "Invalid folder names and real EEXIST retain the form with actionable errors",
  );
  await dialog
    .getByRole("textbox", { name: "Project name", exact: true })
    .fill("Project preview");
  await capture("create-project-dark-en");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  assert((await stat(join(workspace, "Project preview"))).isDirectory());
  const created = (await snapshot()).items.find(
    (project) => project.name === "Project preview",
  );
  assert(created);
  result.checks.push(
    "Creates a real local directory through the project provider",
  );
  await page
    .locator(".project-row")
    .filter({ has: page.getByText("Project preview", { exact: true }) })
    .click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "Rename project", exact: true })
    .click();
  const rename = page.locator(".project-name-dialog");
  await expect(rename).toBeVisible();
  await capture("rename-project-dark-en");
  await rename
    .getByRole("textbox", { name: "Project name", exact: true })
    .fill("Renamed preview");
  await rename
    .getByRole("textbox", { name: "Project name", exact: true })
    .press("Enter");
  await expect(rename).toHaveCount(0);
  const renamed = (await snapshot()).items.find(
    (project) => project.id === created.id,
  );
  assert.equal(renamed.name, "Renamed preview");
  assert.equal(renamed.path, created.path);
  assert((await stat(created.path)).isDirectory());
  result.checks.push(
    "Rename uses a dialog and Enter saves only the display name",
  );
  await openCreate();
  await dialog
    .getByRole("button", { name: "Use an existing folder", exact: true })
    .click();
  await picker(importedFolder);
  await dialog
    .getByRole("button", { name: "Choose folder", exact: true })
    .click();
  await expect(
    dialog.getByRole("textbox", { name: "Project name", exact: true }),
  ).toHaveValue("Existing folder");
  await dialog
    .getByRole("textbox", { name: "Project name", exact: true })
    .fill("Imported preview");
  await dialog
    .getByRole("button", { name: "Add project", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  const count = (await snapshot()).items.length;
  await openCreate();
  await dialog
    .getByRole("button", { name: "Use an existing folder", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "Choose folder", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "Add project", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  assert.equal((await snapshot()).items.length, count);
  result.checks.push(
    "Imports existing folder with display name; repeated import selects existing record",
  );
  await openCreate();
  await dialog
    .getByRole("button", { name: "SSH remote project", exact: true })
    .click();
  await dialog
    .getByRole("textbox", { name: "Host", exact: true })
    .fill("preview.example");
  await dialog.getByRole("button", { name: "Back", exact: true }).click();
  await dialog
    .getByRole("button", { name: "SSH remote project", exact: true })
    .click();
  await expect(
    dialog.getByRole("textbox", { name: "Host", exact: true }),
  ).toHaveValue("preview.example");
  assert.equal(await page.locator('[role="dialog"]').count(), 1);
  await dialog
    .getByRole("combobox", { name: "Authentication", exact: true })
    .click();
  await capture("ssh-auth-menu-dark-en");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  result.checks.push(
    "SSH draft survives Back; one modal; Escape dismisses selector before dialog",
  );
  await page.locator(".composer-project-trigger").first().click();
  await page
    .locator(".composer-project-options")
    .getByRole("button", { name: "Add project…", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "SSH remote project", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  result.checks.push("Composer Add project opens the same three-option dialog");
  await setAppearance("zh-CN", "light", 680);
  await openCreate();
  await expect(
    dialog.getByRole("button", { name: "新建本地项目", exact: true }),
  ).toBeVisible();
  await capture("new-project-light-zh-narrow");
  await dialog
    .getByRole("button", { name: "新建本地项目", exact: true })
    .click();
  await dialog
    .getByRole("textbox", { name: "项目名称", exact: true })
    .fill("示例项目");
  await capture("create-project-light-zh-narrow");
  const bounds = await dialog.boundingBox();
  assert(bounds.x >= 0 && bounds.x + bounds.width <= 681);
  await page.keyboard.press("Escape");
  await openCreate();
  await dialog
    .getByRole("button", { name: "SSH 远程项目", exact: true })
    .click();
  await capture("ssh-project-light-zh-narrow");
  const remoteBounds = await dialog.boundingBox();
  assert(remoteBounds.x >= 0 && remoteBounds.x + remoteBounds.width <= 681);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 900, height: 820 });
  await page
    .locator(".project-row")
    .filter({ has: page.getByText("Renamed preview", { exact: true }) })
    .click({ button: "right" });
  await capture("project-menu-light-zh");
  await page.getByRole("menuitem", { name: "重命名项目", exact: true }).click();
  await capture("rename-project-light-zh-narrow");
  await page.keyboard.press("Escape");
  result.checks.push(
    "Chinese light theme and narrow window remain aligned; menus and Escape work",
  );
  assert.deepEqual(result.pageErrors, []);
  assert.deepEqual(result.consoleErrors, []);
  result.passed = true;
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify(result, null, 2));
  if (process.argv.includes("--preview")) {
    await app.evaluate(({ dialog }) => {
      dialog.showOpenDialog = globalThis.__projectDialogOpenDialog;
      delete globalThis.__projectDialogOpenDialog;
    });
    await setAppearance("zh-CN", "dark", 1180);
    const previewSession = await page.context().newCDPSession(page);
    await previewSession.send("Emulation.clearDeviceMetricsOverride");
    await previewSession.detach();
    await openCreate();
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find((window) =>
        window.webContents.getURL().startsWith("pal-application:"),
      );
      window?.on("page-title-updated", (event) => event.preventDefault());
      window?.setTitle("PAL · 项目弹窗预览（隔离资料）");
      window?.show();
      window?.focus();
    });
    await capture("preview-project-dialog-zh-dark");
    await writeFile(
      join(artifacts, "result.json"),
      JSON.stringify(result, null, 2),
    );
    console.log(
      `PREVIEW_READY ${JSON.stringify({ artifacts, pid: app.process().pid })}`,
    );
    await new Promise((done) => app.once("close", done));
    app = undefined;
  }
} catch (error) {
  result.failure = error.stack || String(error);
  if (page) {
    result.visibleText = await page
      .locator("body")
      .innerText()
      .catch(() => "");
    await capture("failure").catch(() => {});
  }
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  console.error(JSON.stringify(result, null, 2));
  throw error;
} finally {
  if (app) await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
}
