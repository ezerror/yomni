import { _electron, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import {
  nativeContributionCall,
  nativeServiceCall,
  workbenchPage,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const desktop = resolve(import.meta.dirname, "../..");
const evidence = join(desktop, "artifacts/desktop", "multi-repo-" + Date.now());
const fixture = await mkdtemp(join(tmpdir(), "yomni-multi-repo-"));
const workspace = join(fixture, "project"),
  sibling = join(fixture, "notes"),
  external = join(fixture, "api"),
  profile = join(evidence, "profile");
const git = (dir, ...args) =>
  execFileSync("git", ["-C", dir, ...args], {
    windowsHide: true,
    encoding: "utf8",
  }).trim();
for (const dir of [
  workspace,
  sibling,
  external,
  profile,
  join(workspace, "frontend"),
])
  await mkdir(dir, { recursive: true });
for (const [dir, content] of [
  [join(workspace, "frontend"), "Frontend change"],
  [external, "API change"],
]) {
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Fixture");
  git(dir, "config", "user.email", "fixture@example.invalid");
  await writeFile(join(dir, "same.txt"), "Base\n");
  git(dir, "add", ".");
  git(
    dir,
    "-c",
    "user.name=QA",
    "-c",
    "user.email=qa@example.invalid",
    "commit",
    "-qm",
    "Base",
  );
  await writeFile(join(dir, "same.txt"), content + "\n");
}
git(external, "branch", "qa-api");
const config = join(evidence, "config.yml");
await writeFile(
  config,
  (await readFile(join(desktop, "config/default.yml"), "utf8")).replace(
    "yomni.user-accounts: { enabled: true }",
    "yomni.user-accounts: { enabled: false }",
  ),
);
const plugins = await prepareBundledPlugins();
const env = {
  ...process.env,
  YOMNI_DEFAULT_CONFIG: config,
  YOMNI_TEST_DATA: profile,
  YOMNI_DATA_DIR: profile,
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
const app = await _electron.launch({
  args: [join(desktop, "tests/desktop/bootstrap.mjs")],
  cwd: desktop,
  env,
});
let page,
  logs = "";
for (const stream of [app.process().stdout, app.process().stderr])
  stream?.on("data", (data) => {
    logs = (logs + data).slice(-180000);
  });
try {
  page = await workbenchPage(app);
  page.setDefaultTimeout(15000);
  const call = (alias, method, input) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  await call("projectOperations", "importDirectory", {
    path: workspace,
    displayName: "Multi repo",
  });
  const project = (await call("projects", "list", {})).items.find(
    (p) => p.name === "Multi repo",
  );
  await call("projectOperations", "select", { id: project.id });
  const conversation = await call("workflowWrite", "create", {
    args: [project.id],
  });
  await call("workflowWrite", "appendMessage", {
    args: [
      conversation.id,
      {
        id: randomUUID(),
        role: "user",
        content: "Repository review fixture",
        createdAt: new Date().toISOString(),
      },
      project.id,
    ],
  });
  await page.reload();
  const chat = page
    .getByRole("button", { name: "Repository review fixture", exact: true })
    .first();
  await chat.click();
  const actions = page
    .locator(".yomni-capsule-button")
    .and(page.getByRole("button", { name: /^(项目操作|Project actions)$/ }))
    .last();
  const related = page.getByRole("button", {
    name: /^(关联目录|Related folders)$/,
  });
  async function attach(path) {
    await app.evaluate(({ dialog, BrowserWindow }, path) => {
      const focused = BrowserWindow.getFocusedWindow;
      BrowserWindow.getFocusedWindow = () => null;
      dialog.showOpenDialog = async (owner) => {
        BrowserWindow.getFocusedWindow = focused;
        if (!owner?.webContents.getURL().startsWith("yomni-application:"))
          throw new Error("Picker did not receive the originating workbench window");
        return { canceled: false, filePaths: [path] };
      };
    }, path);
    await related.click();
    await page
      .getByRole("menuitem", { name: /^关联目录…$|^Attach folder…$/ })
      .click();
    await expect
      .poll(() =>
        page.locator(".project-card .project-error").allTextContents(),
      )
      .toEqual([]);
    await related.click();
    await expect(
      page.getByRole("menuitem", {
        name: new RegExp(path.split(/[\\/]/).at(-1) + "$"),
      }),
    ).toBeVisible({ timeout: 20000 });
    await page.keyboard.press("Escape");
    if (!(await related.isVisible())) await actions.click();
  }
  await actions.click();
  await attach(external);
  await attach(sibling);
  const select = page.getByRole("button", {
    name: /^(选择仓库|Select repository)$/,
  });
  await select.click();
  await expect(
    page.getByRole("menuitem", { name: "api", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "notes", exact: true }),
  ).toHaveCount(0);
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(evidence, "repository-menu.png") });
  await page.getByRole("menuitem", { name: "api", exact: true }).click();
  await expect(select).toContainText("api");
  const repoButton = (name) =>
    page
      .locator(".project-card button.project-row")
      .filter({ hasText: new RegExp("^" + name + "\\+") });
  await expect(repoButton("api")).toBeVisible({ timeout: 30000 });
  await page.screenshot({ path: join(evidence, "repositories.png") });
  for (const [name, content] of [
    ["api", "API change"],
    ["frontend", "Frontend change"],
  ]) {
    await repoButton(name).click();
    await expect(page.locator(".review-app:visible").last()).toContainText(
      content,
      { timeout: 30000 },
    );
    await page.getByRole("tab", { name: new RegExp("^" + name + " · ") }).click();
    await expect(page.locator(".project-card:visible")).toHaveCount(0);
    await page.screenshot({ path: join(evidence, name + "-diff.png") });
    await chat.click();
    await actions.click();
  }
  await page.getByRole("button", { name: "提交改动", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "提交改动" });
  await dialog.getByRole("textbox", { name: "提交说明" }).fill("API only");
  await dialog.getByRole("switch", { name: "包含全部改动" }).click();
  await dialog.getByRole("button", { name: "提交", exact: true }).click();
  await expect
    .poll(() => git(external, "log", "-1", "--format=%s"))
    .toBe("API only");
  await expect
    .poll(() => git(join(workspace, "frontend"), "status", "--porcelain"))
    .toContain("same.txt");
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "选择分支", exact: true }).click();
  await page.getByRole("menuitem", { name: "qa-api", exact: true }).click();
  await expect
    .poll(() => git(external, "branch", "--show-current"))
    .toBe("qa-api");
  await expect
    .poll(() => git(join(workspace, "frontend"), "branch", "--show-current"))
    .toBe("main");
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await resizeNativeWorkbench(app, page, 820, 710);
  await related.click();
  await expect(page.getByRole("menuitem", { name: /notes$/ })).toBeVisible();
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(evidence, "folders-narrow.png") });
  await page.getByRole("menuitem", { name: /api$/ }).click();
  await expect(select).toContainText("frontend");
  await expect(repoButton("api")).toHaveCount(0, { timeout: 20000 });
  console.log("PASS", evidence);
} catch (error) {
  await page
    ?.screenshot({ path: join(evidence, "failure.png") })
    .catch(() => {});
  await writeFile(
    join(evidence, "failure.txt"),
    String(error) +
      "\n" +
      (await page?.locator("body").innerText()) +
      "\n" +
      logs,
  );
  console.error("Evidence", evidence);
  throw error;
} finally {
  await app.close();
}
