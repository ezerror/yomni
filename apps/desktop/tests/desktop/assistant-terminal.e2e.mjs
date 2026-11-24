import { _electron as electron, expect } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import {
  workbenchPage,
  nativeServiceCall,
  nativeContributionCall,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";
const workspace = fileURLToPath(new URL("../../../../", import.meta.url));
const appRoot = join(workspace, "apps/desktop");
const artifacts = join(
  appRoot,
  "artifacts/desktop",
  "assistant-terminal-" + Date.now(),
);
const data = join(artifacts, "profile");
await mkdir(data, { recursive: true });
const plugins = await prepareBundledPlugins();
const config = join(artifacts, "default.yml");
await writeFile(
  config,
  (await readFile(join(appRoot, "config/default.yml"), "utf8")).replace(
    "yomni.user-accounts: { enabled: true }",
    "yomni.user-accounts: { enabled: false }",
  ),
);
const bootstrap = join(artifacts, "bootstrap.mjs");
await writeFile(
  bootstrap,
  "import {app} from 'electron';\napp.setPath('userData'," +
    JSON.stringify(data) +
    ");\nawait import(" +
    JSON.stringify(pathToFileURL(join(appRoot, "out/main/index.js")).href) +
    ");\n",
);
const env = {
  ...process.env,
  YOMNI_DATA_DIR: data,
  YOMNI_DEFAULT_CONFIG: config,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.YOMNI_DEV_BRIDGE_DIR;
delete env.YOMNI_CONFIG;
let application, page;
const errors = [],
  logs = [],
  checks = [];
const record = (value) => {
  checks.push(value);
  console.log(value);
};
try {
  application = await electron.launch({
    args: [bootstrap],
    cwd: appRoot,
    env,
    timeout: 60000,
  });
  application.process().stderr?.on("data", (value) => logs.push(String(value)));
  page = await workbenchPage(application);
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type()))
      logs.push(message.text());
  });
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  await nativeServiceCall(page, "appearance", "setMode", { mode: "light" });
  await page.reload();
  await page
    .locator(".workspace-mode-switch")
    .filter({ visible: true })
    .first()
    .getByRole("tab", { name: "伙伴", exact: true })
    .click();
  await expect(page.locator(".assistant-plugin-content")).toBeVisible();
  record(
    "Assistant mode opens in the real native workbench with isolated data",
  );
  await page.getByRole("button", { name: "切换底栏", exact: true }).click();
  const screen = page.locator(".xterm-screen").first();
  await expect(screen).toBeVisible({ timeout: 20000 });
  const terminalInput = page.locator(".xterm-helper-textarea").first();
  await terminalInput.focus();
  await page.keyboard.type(
    "Write-Output ('YOMNI_' + 'TERMINAL_OK'); (Get-Location).Path",
  );
  await page.keyboard.press("Enter");
  await expect(screen).toContainText("YOMNI_TERMINAL_OK", { timeout: 15000 });
  const list = () =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      "workflowQuery",
      "list",
      { args: [] },
    );
  const rows = await list();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].hidden, true);
  assert.ok(rows[0].workspaceBinding?.path);
  await expect(screen).toContainText(rows[0].workspaceBinding.path);
  await page.screenshot({ path: join(artifacts, "terminal-light.png") });
  record(
    "Assistant terminal opens from a draft, runs a real command and uses its bound directory",
  );
  await page.getByRole("button", { name: "切换底栏", exact: true }).click();
  await page.getByRole("button", { name: "切换底栏", exact: true }).click();
  await expect(screen).toContainText("YOMNI_TERMINAL_OK");
  assert.equal((await list()).length, 1);
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await resizeNativeWorkbench(application, page, 800, 680);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(artifacts, "terminal-dark-narrow.png") });
  record(
    "Hiding and reopening retains the same terminal; dark and narrow layout verified",
  );
  assert.deepEqual(
    logs.filter((value) =>
      /Terminal panel startup failed|Plugin panel failed to open/.test(value),
    ),
    [],
  );
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ artifacts, checks }));
} catch (error) {
  console.error(error);
  if (page && !page.isClosed())
    await page
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
  throw error;
} finally {
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify({ checks, errors, logs }, null, 2),
  );
  if (application) {
    const child = application.process();
    await Promise.race([
      application.evaluate(({ app }) => app.exit(0)).catch(() => {}),
      new Promise((done) => setTimeout(done, 2000)),
    ]);
    if (child.exitCode === null) {
      await promisify(execFile)(
        "taskkill",
        ["/PID", String(child.pid), "/T", "/F"],
        { windowsHide: true },
      ).catch(() => {});
    }
  }
}
