import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { mkdir, writeFile, stat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  workbenchPage,
  nativeContributionCall,
  nativeServiceCall,
} from "./native-services.mjs";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import {
  expectNativeWorkbenchViewport,
  resizeNativeWorkbench,
} from "./native-window.mjs";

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
const exec = promisify(execFile);
const repository = join(artifacts, "source-repository");
await mkdir(repository);
await exec("git", ["init", repository], { windowsHide: true });
await writeFile(join(repository, "README.md"), "Project clone acceptance\n");
await exec("git", ["-C", repository, "add", "."], { windowsHide: true });
await exec(
  "git",
  [
    "-C",
    repository,
    "-c",
    "user.name=Yomni fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-m",
    "fixture",
  ],
  { windowsHide: true },
);
const plugins = await prepareBundledPlugins();
const bootstrap = join(artifacts, "bootstrap.mjs");
await writeFile(
  bootstrap,
  `import {app} from 'electron';\napp.setPath('userData',${JSON.stringify(profile)});\nawait import(${JSON.stringify(pathToFileURL(join(desktop, "out/main/index.js")).href)});\n`,
);
const config = join(artifacts, "default.yml");
await writeFile(
  config,
  (await readFile(join(desktop, "config/default.yml"), "utf8")).replace(
    "yomni.user-accounts: { enabled: true }",
    "yomni.user-accounts: { enabled: false }",
  ),
);
const env = {
  ...process.env,
  YOMNI_DATA_DIR: profile,
  YOMNI_DEFAULT_CONFIG: config,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.YOMNI_DEV_BRIDGE_DIR;
delete env.YOMNI_CONFIG;
const result = {
  artifacts,
  screenshots: [],
  checks: [],
  pageErrors: [],
  consoleErrors: [],
  consoleWarnings: [],
  backendLog: [],
};
let app, page, cloneServer;
let cloneRequests = 0;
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
      ["yomni.app-shell.workspace"],
      "projects",
      "snapshot",
    )
  ).snapshot;
const setAppearance = async (locale, mode, width = 1180) => {
  await nativeServiceCall(page, "appearance", "setMode", { mode });
  await page.evaluate(
    ({ locale, mode }) => {
      localStorage.setItem("yomni.locale", locale);
      const theme = JSON.parse(localStorage.getItem("yomni.theme") || "{}");
      localStorage.setItem("yomni.theme", JSON.stringify({ ...theme, mode }));
    },
    { locale, mode },
  );
  await resizeNativeWorkbench(app, page, width, 820);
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
      .getByRole("menuitem", { name: /Add project|添加项目/ })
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
  app
    .process()
    .stderr?.on("data", (chunk) => result.backendLog.push(String(chunk)));
  page = await workbenchPage(app);
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => result.pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") result.consoleErrors.push(message.text());
    if (message.type() === "warning")
      result.consoleWarnings.push(message.text());
  });
  await page
    .locator(".project-picker")
    .first()
    .waitFor({ state: "visible", timeout: 60000 });
  await setAppearance("en", "dark");
  await openCreate();
  const dialog = page.locator(".project-create-dialog");
  await expect(
    dialog.getByRole("tab", { name: "Create project", exact: true }),
  ).toBeVisible();
  await expect(dialog.locator(".project-type-option")).toHaveCount(4);
  await expect(dialog.locator(".yomni-dialog-footer")).toHaveCount(1);
  const cards = await dialog
    .locator(".project-type-option")
    .evaluateAll((items) =>
      items.map((item) => {
        const r = item.getBoundingClientRect();
        return { x: r.x, y: r.y };
      }),
    );
  assert.equal(cards[0].y, cards[1].y);
  assert.equal(cards[2].y, cards[3].y);
  assert(cards[2].y === cards[0].y && cards[1].x > cards[0].x);
  await capture("new-project-dark-en");
  await dialog
    .getByRole("tab", { name: "Create project", exact: true })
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
  await dialog
    .getByRole("tab", { name: "Clone Git repository", exact: true })
    .click();
  await dialog
    .getByRole("tab", { name: "Create project", exact: true })
    .click();
  await expect(
    dialog.getByRole("textbox", { name: "Project name", exact: true }),
  ).toHaveValue("Project preview");
  result.checks.push(
    "Folder-picker cancel and switching source preserve local draft",
  );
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
  await dialog
    .getByRole("button", { name: "Choose project icon and color", exact: true })
    .click();
  const appearance = page.locator(".yomni-appearance-picker");
  await appearance.getByRole("button", { name: "Rocket", exact: true }).click();
  await appearance.getByRole("button", { name: "Teal", exact: true }).click();
  result.popupMount = await appearance.evaluate((node) => ({
    ownerDialog: !!node.closest('[data-ui-overlay="dialog"]'),
    state: node.getAttribute("data-state"),
    marker: node.getAttribute("data-ui-overlay"),
    pointer: getComputedStyle(node).pointerEvents,
  }));
  await capture("appearance-picker-dark-en");
  await page.keyboard.press("Escape");
  await expect(appearance).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-appearance-icon="rocket"]')).toHaveCount(
    1,
  );
  await capture("create-project-dark-en");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  assert((await stat(join(workspace, "Project preview"))).isDirectory());
  const created = (await snapshot()).items.find(
    (project) => project.name === "Project preview",
  );
  assert(created);
  const accessFor = async (id) =>
    JSON.parse(
      await readFile(
        join(
          profile,
          "data",
          "plugins",
          "storage",
          "yomni.agent-tools",
          "tools.json",
        ),
        "utf8",
      ),
    ).projects?.[id];
  await expect.poll(() => accessFor(created.id)).toBe("edit");
  assert.deepEqual(created.appearance, { icon: "rocket", color: "teal" });
  await expect(
    page.locator(
      `.project-tree[data-project-id="${created.id}"] [data-appearance-icon="rocket"]`,
    ),
  ).toBeVisible();
  result.checks.push(
    "Creates a real local directory through the project provider",
  );
  await page
    .locator(".project-row")
    .filter({ has: page.getByText("Project preview", { exact: true }) })
    .click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "Project settings", exact: true })
    .click();
  const rename = page.locator(".project-settings-dialog");
  await expect(rename).toBeVisible();
  await rename.getByRole("tab", { name: "Working directory" }).click();
  await expect(rename.getByText(created.path, { exact: true })).toBeVisible();
  await capture("working-directory");
  await rename.getByRole("tab", { name: "Project tools" }).click();
  await expect(
    rename.getByText("Worktree directory", { exact: true }),
  ).toBeVisible();
  const defaultRoot = rename.getByText("Default directory", { exact: true });
  await expect(defaultRoot).toBeVisible();
  await picker(workspace);
  await rename
    .getByRole("button", { name: "Choose folder", exact: true })
    .click();
  await rename.getByRole("button", { name: "Save directory" }).click();
  await expect(rename.getByText(workspace, { exact: true })).toBeVisible();
  await capture("project-tools");
  await rename.getByRole("button", { name: "Restore default" }).click();
  await expect(defaultRoot).toBeVisible();
  result.checks.push(
    "The contributed project tools tab reads, saves and resets the worktree directory",
  );
  await rename.getByRole("tab", { name: "General" }).click();
  await expect(
    rename.getByRole("button", { name: "Save", exact: true }),
  ).toBeDisabled();
  await expect(rename.locator('[data-appearance-icon="rocket"]')).toHaveCount(
    1,
  );
  await rename
    .getByRole("button", { name: "Change project icon and color", exact: true })
    .click();
  await page
    .locator(".yomni-appearance-picker")
    .getByRole("button", { name: "Book", exact: true })
    .click();
  await page
    .locator(".yomni-appearance-picker")
    .getByRole("button", { name: "Purple", exact: true })
    .click();
  await page.keyboard.press("Escape");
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
  assert.deepEqual(renamed.appearance, { icon: "book", color: "purple" });
  assert((await stat(created.path)).isDirectory());
  await page
    .locator(".project-row")
    .filter({ hasText: "Renamed preview" })
    .hover();
  const preview = page.locator(".project-preview");
  await expect(preview.locator('[data-appearance-icon="book"]')).toBeVisible();
  const assertRenderedColor = async (icon) => {
    const rendered = await icon.evaluate((node) => ({
      color: getComputedStyle(node).color,
      glyph: getComputedStyle(node.querySelector("svg")).color,
      mask: getComputedStyle(node).maskImage,
      width: node.getBoundingClientRect().width,
    }));
    assert.equal(rendered.glyph, rendered.color);
    assert.equal(rendered.mask, "none");
    assert(rendered.width >= 14 && rendered.width <= 16);
  };
  await assertRenderedColor(preview.locator('[data-appearance-icon="book"]'));
  await assertRenderedColor(
    page.locator('.project-row [data-appearance-icon="book"]'),
  );
  await capture("project-preview-dark-en");
  await preview
    .getByRole("button", { name: "Project settings", exact: true })
    .click();
  await expect(
    rename.locator('[data-appearance-color="purple"]'),
  ).toBeVisible();
  await rename.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.mouse.move(0, 0);
  await page.locator(".composer-project-trigger").first().click();
  await expect(
    page.locator('.composer-project-options [data-appearance-icon="book"]'),
  ).toBeVisible();
  await capture("project-selector-dark-en");
  await assertRenderedColor(
    page.locator('.composer-project-options [data-appearance-icon="book"]'),
  );
  await page.keyboard.press("Escape");
  result.checks.push(
    "Edit saves name and appearance atomically; preview and composer selector share the saved icon and color",
  );
  await openCreate();
  await picker(null);
  await dialog
    .getByRole("tab", { name: "Add local folder", exact: true })
    .click();
  await expect(dialog.locator(".project-type-option")).toHaveCount(4);
  await dialog
    .getByRole("button", { name: "Choose folder", exact: true })
    .click();
  await picker(importedFolder);
  await dialog
    .getByRole("button", { name: "Choose folder", exact: true })
    .click();
  await expect(
    dialog.getByRole("textbox", { name: "Project name", exact: true }),
  ).toHaveValue("Existing folder");
  await dialog
    .getByRole("button", { name: "Choose project icon and color", exact: true })
    .click();
  await appearance.getByRole("button", { name: "Code", exact: true }).click();
  await appearance.getByRole("button", { name: "Blue", exact: true }).click();
  await page.keyboard.press("Escape");
  await dialog
    .getByRole("textbox", { name: "Project name", exact: true })
    .fill("Imported preview");
  await dialog
    .getByRole("button", { name: "Add project", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  const afterImport = await snapshot();
  assert.deepEqual(
    afterImport.items.find((p) => p.name === "Imported preview").appearance,
    { icon: "code", color: "blue" },
  );
  const count = afterImport.items.length;
  await openCreate();
  await dialog
    .getByRole("tab", { name: "Add local folder", exact: true })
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
    .getByRole("tab", { name: "Clone Git repository", exact: true })
    .click();
  await dialog
    .getByRole("textbox", { name: "Repository URL", exact: true })
    .fill(repository);
  await expect(
    dialog.getByRole("textbox", { name: "Folder name", exact: true }),
  ).toHaveValue("source-repository");
  await dialog
    .getByRole("textbox", { name: "Folder name", exact: true })
    .fill("Cloned project");
  await dialog
    .getByRole("button", { name: "Choose project icon and color", exact: true })
    .click();
  await appearance
    .getByRole("button", { name: "Terminal", exact: true })
    .click();
  await appearance.getByRole("button", { name: "Orange", exact: true }).click();
  await page.keyboard.press("Escape");
  await dialog
    .getByRole("textbox", { name: "Save location", exact: true })
    .fill(workspace);
  await dialog
    .locator(".yomni-project-access [role=group] button")
    .first()
    .click();
  await capture("clone-project-dark-en");
  await dialog.getByRole("button", { name: "Clone", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await dialog.count()) === 0 ||
        (await dialog
          .getByRole("alert")
          .isVisible()
          .catch(() => false)),
      { timeout: 45000 },
    )
    .toBe(true);
  if (await dialog.count())
    throw new Error(
      "Unexpected clone failure: " + result.consoleWarnings.join("\n"),
    );
  const cloneProject = (await snapshot()).items.find(
    (project) => project.name === "Cloned project",
  );
  assert(cloneProject, "Successful clone must be registered as a real project");
  await expect.poll(() => accessFor(cloneProject.id)).toBe("review");
  assert.deepEqual(cloneProject.appearance, {
    icon: "terminal",
    color: "orange",
  });
  assert.equal(
    (await readFile(join(cloneProject.path, "README.md"), "utf8")).replace(
      /\r\n/g,
      "\n",
    ),
    "Project clone acceptance\n",
  );
  assert.equal(
    (await exec("git", ["-C", cloneProject.path, "rev-parse", "HEAD"])).stdout,
    (await exec("git", ["-C", repository, "rev-parse", "HEAD"])).stdout,
  );
  result.checks.push(
    "Clones a real local Git repository and registers its actual folder",
  );
  await openCreate();
  await dialog
    .getByRole("tab", { name: "Clone Git repository", exact: true })
    .click();
  await dialog
    .getByRole("textbox", { name: "Repository URL", exact: true })
    .fill(repository);
  await dialog
    .getByRole("textbox", { name: "Folder name", exact: true })
    .fill("Cloned project");
  await dialog
    .getByRole("textbox", { name: "Save location", exact: true })
    .fill(workspace);
  await dialog.getByRole("button", { name: "Clone", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("already exists", {
    timeout: 30000,
  });
  await dialog
    .getByRole("textbox", { name: "Repository URL", exact: true })
    .fill(join(artifacts, "missing-repository.git"));
  await dialog
    .getByRole("textbox", { name: "Folder name", exact: true })
    .fill("Failed clone");
  await dialog.getByRole("button", { name: "Clone", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Cannot access this repository",
    { timeout: 30000 },
  );
  assert(
    !(await snapshot()).items.some(
      (project) => project.name === "Failed clone",
    ),
  );
  await page.keyboard.press("Escape");
  result.checks.push(
    "Clone conflicts preserve existing files; failed clones do not add projects",
  );
  cloneServer = createServer(() => {
    cloneRequests++;
  });
  await new Promise((done) => cloneServer.listen(0, "127.0.0.1", done));
  const stalledRepository = `http://127.0.0.1:${cloneServer.address().port}/stalled.git`;
  for (const background of [false, true]) {
    const name = background ? "Background clone" : "Cancelled clone";
    const before = cloneRequests;
    await openCreate();
    await dialog
      .getByRole("tab", { name: "Clone Git repository", exact: true })
      .click();
    await dialog
      .getByRole("textbox", { name: "Repository URL", exact: true })
      .fill(stalledRepository);
    await dialog
      .getByRole("textbox", { name: "Folder name", exact: true })
      .fill(name);
    await dialog
      .getByRole("textbox", { name: "Save location", exact: true })
      .fill(workspace);
    await dialog.getByRole("button", { name: "Clone", exact: true }).click();
    await expect
      .poll(() => cloneRequests, { timeout: 30000 })
      .toBeGreaterThan(before);
    await expect(dialog.getByRole("progressbar")).not.toHaveAttribute("value");
    if (background) {
      await dialog
        .getByRole("button", { name: "Continue in background", exact: true })
        .click();
      await expect(dialog).toHaveCount(0);
      await page
        .getByRole("button", { name: /^(Background tasks|后台任务)$/ })
        .click();
      const taskCard = page
        .locator(".yomni-task-card")
        .filter({ hasText: "Clone Background clone" });
      await expect(taskCard).toBeVisible();
      await capture("clone-background-task-dark-en");
      await taskCard
        .getByRole("button", {
          name: /^(取消|Cancel )Clone Background clone$/,
        })
        .click();
      await expect(
        page
          .locator(".yomni-task-running")
          .filter({ hasText: "Clone Background clone" }),
      ).toHaveCount(0, { timeout: 30000 });
      await page.keyboard.press("Escape");
    } else {
      await capture("clone-progress-dark-en");
      await dialog
        .getByRole("button", { name: "Stop clone", exact: true })
        .click();
      await expect(dialog.getByRole("alert")).toContainText("Clone cancelled", {
        timeout: 30000,
      });
      await expect(
        dialog.getByRole("textbox", { name: "Folder name", exact: true }),
      ).toHaveValue(name);
      await page.keyboard.press("Escape");
    }
    assert(!(await snapshot()).items.some((project) => project.name === name));
  }
  result.checks.push(
    "Real waiting Git process uses indeterminate progress, cancels in the dialog and global task center, and survives background dismissal without registering partial projects",
  );
  cloneServer.closeAllConnections();
  await new Promise((done) => cloneServer.close(done));
  cloneServer = undefined;
  await openCreate();
  await dialog
    .getByRole("tab", { name: "Add SSH remote folder", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "New connection", exact: true })
    .click();
  const connectionEditor = page.locator(".ssh-connection-dialog");
  await expect(connectionEditor).toBeVisible();
  await capture("ssh-connection-editor-dark-en");
  await page.keyboard.press("Escape");
  await expect(connectionEditor).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  result.checks.push(
    "SSH reuses the plugin connection editor; nested Escape preserves the project dialog",
  );
  await page.locator(".composer-project-trigger").first().click();
  await page
    .locator(".composer-project-options")
    .getByRole("menuitem", { name: "Add project…", exact: true })
    .click();
  await expect(
    dialog.getByRole("tab", { name: "Add SSH remote folder", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  result.checks.push("Composer Add project opens the same four-option dialog");
  await setAppearance("zh-CN", "light", 680);
  await openCreate();
  await expect(
    dialog.getByRole("tab", { name: "创建项目", exact: true }),
  ).toBeVisible();
  await capture("new-project-light-zh-narrow");
  await dialog.getByRole("tab", { name: "创建项目", exact: true }).click();
  await dialog
    .getByRole("textbox", { name: "项目名称", exact: true })
    .fill("示例项目");
  await dialog
    .getByRole("button", { name: "选择项目图标和颜色", exact: true })
    .click();
  await appearance.getByRole("button", { name: "相机", exact: true }).click();
  await appearance.getByRole("button", { name: "绿色", exact: true }).click();
  await capture("appearance-picker-light-zh-narrow");
  await appearance
    .getByRole("button", { name: "恢复默认", exact: true })
    .click();
  await expect(dialog.locator('[data-appearance-icon="auto"]')).toHaveCount(1);
  await page.keyboard.press("Escape");
  await capture("create-project-light-zh-narrow");
  const bounds = await dialog.boundingBox();
  assert(bounds.x >= 0 && bounds.x + bounds.width <= 681);
  await page.keyboard.press("Escape");
  await openCreate();
  await dialog
    .getByRole("tab", { name: "添加 SSH 远程目录", exact: true })
    .click();
  await capture("ssh-project-light-zh-narrow");
  const remoteBounds = await dialog.boundingBox();
  assert(remoteBounds.x >= 0 && remoteBounds.x + remoteBounds.width <= 681);
  await page.keyboard.press("Escape");
  await resizeNativeWorkbench(app, page, 900, 820);
  await page
    .locator(".project-row")
    .filter({ has: page.getByText("Renamed preview", { exact: true }) })
    .click({ button: "right" });
  await capture("project-menu-light-zh");
  await page.getByRole("menuitem", { name: "项目设置", exact: true }).click();
  await expect(
    page.locator('.project-settings-dialog [data-appearance-icon="book"]'),
  ).toHaveCount(1);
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
    await expectNativeWorkbenchViewport(app, page);
    await openCreate();
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find((window) =>
        window.webContents.getURL().startsWith("yomni-application:"),
      );
      window?.on("page-title-updated", (event) => event.preventDefault());
      window?.setTitle("Yomni · 项目弹窗预览（隔离资料）");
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
  if (app) {
    const child = app.process();
    const exited = new Promise((done) => child.once("exit", done));
    let closeTimer;
    try {
      void app.evaluate(({ app }) => app.exit(0)).catch(() => {});
      await Promise.race([
        exited,
        new Promise((done) => {
          closeTimer = setTimeout(done, 3000);
        }),
      ]);
      if (child.exitCode === null && child.signalCode === null) {
        if (process.platform === "win32")
          await exec("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
            windowsHide: true,
          });
        else child.kill("SIGKILL");
      }
    } finally {
      clearTimeout(closeTimer);
    }
  }
  if (cloneServer) {
    await new Promise((done) => {
      cloneServer.close(done);
      cloneServer.closeAllConnections();
    });
  }
}
