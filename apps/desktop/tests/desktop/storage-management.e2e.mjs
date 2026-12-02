import assert from "node:assert/strict";
import { cp, mkdir, readFile, rename, writeFile, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { createRequire } from "node:module";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { stageBundledPlugins } from "../../tools/distribution/bundled-product.mjs";
import { localAuthFixture } from "./local-auth-fixture.mjs";
import {
  prepareAccount,
  workbenchPage,
  nativeServiceCall,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";
const desktop = resolve(".");
const artifacts = join(
  desktop,
  "artifacts/desktop",
  `storage-management-${Date.now()}`,
);
const home = join(artifacts, "home");
await mkdir(home, { recursive: true });
const require = createRequire(import.meta.url);
const electronExecutable = require("electron");
const mac = process.platform === "darwin";
const runtime = mac
  ? resolve(electronExecutable, "../../..")
  : dirname(electronExecutable);
const fixtureRuntime = join(artifacts, "runtime", basename(runtime));
await cp(runtime, fixtureRuntime, { recursive: true, verbatimSymlinks: true });
let executablePath = join(
  fixtureRuntime,
  relative(runtime, electronExecutable),
);
if (!mac) {
  const renamed = join(
    fixtureRuntime,
    process.platform === "win32"
      ? "YomniStorageFixture.exe"
      : "yomni-storage-fixture",
  );
  await rename(executablePath, renamed);
  executablePath = renamed;
}
const resources = join(
  fixtureRuntime,
  mac ? "Contents/Resources" : "resources",
);
const fixtureApp = join(resources, "app");
await mkdir(fixtureApp, { recursive: true });
await mkdir(join(resources, "config"), { recursive: true });
const version = JSON.parse(
  await readFile(join(desktop, "package.json"), "utf8"),
).version;
await writeFile(
  join(fixtureApp, "package.json"),
  JSON.stringify({ name: "yomni-storage-fixture", version, main: "main.mjs" }),
);
await writeFile(
  join(fixtureApp, "main.mjs"),
  `await import(${JSON.stringify(new URL("./storage-management-bootstrap.mjs", import.meta.url).href)});`,
);
await cp(
  join(desktop, "market-source.json"),
  join(resources, "market-source.json"),
);
const auth = await localAuthFixture();
const config = parse(
  await readFile(join(desktop, "config/default.yml"), "utf8"),
);
config.profiles.default.plugins["yomni.user-accounts"].config = auth.config;
config.profiles.default.plugins["yomni.memory"].enabled = false;
config.profiles.default.plugins["yomni.updates"].enabled = false;
const configuration = join(resources, "config/default.yml");
await writeFile(configuration, stringify(config));
await stageBundledPlugins(
  join(desktop, "plugin-packages"),
  config,
  join(resources, "plugins"),
  version,
  join(desktop, "artifacts/bundled-plugins"),
);
const env = {
  ...process.env,
  // Keep the original signed executable name inside the macOS bundle.
  ...(mac ? { ELECTRON_FORCE_IS_PACKAGED: "1" } : {}),
  YOMNI_STORAGE_TEST_HOME: home,
  ELECTRON_RENDERER_URL: "",
};
for (const key of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_DATA_DIR",
  "YOMNI_TEST_DATA",
  "YOMNI_DEV_BRIDGE_DIR",
  "YOMNI_CONFIG",
  "YOMNI_DEFAULT_CONFIG",
  "YOMNI_PLUGINS_DIR",
  "YOMNI_TRUSTED_CORE_PLUGINS_DIR",
])
  delete env[key];
let application, nativeProcess, page;
const result = { artifacts, checks: [], pageErrors: [], passed: false };
async function launch(checkpoint = "before-settings") {
  application = await electron.launch({
    executablePath,
    args: [],
    cwd: desktop,
    env,
  });
  nativeProcess = application.process();
  nativeProcess.stderr.on("data", (value) => {
    if (process.env.YOMNI_STORAGE_DEBUG) process.stderr.write(value);
  });
  page = await workbenchPage(application);
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => result.pageErrors.push(error.message));
  await prepareAccount(page, auth.credentials);
  await resizeNativeWorkbench(application, page, 1100, 760);
  await capture(checkpoint);
  await page.getByRole("button", { name: /^(账户菜单|Account menu)$/ }).click();
  await page.getByRole("menuitem", { name: /^(设置|Settings)/ }).click();
  await page.getByRole("button", { name: /^(存储|Storage)$/ }).click();
  await expect(
    page.getByText(/应用资料目录|Application data directory/, { exact: true }),
  ).toBeVisible();
}
async function capture(name) {
  await page.waitForTimeout(500);
  await page.screenshot({
    path: join(artifacts, `${name}.png`),
    animations: "disabled",
  });
}
async function stop() {
  if (application) {
    const current = application;
    application = undefined;
    if (nativeProcess.exitCode === null && nativeProcess.signalCode === null) {
      let timeout;
      try {
        await Promise.race([
          current.close().catch((error) => {
            if (
              nativeProcess.exitCode === null &&
              nativeProcess.signalCode === null
            )
              throw error;
          }),
          new Promise((_, reject) => {
            timeout = setTimeout(
              () => reject(new Error("Isolated Yomni did not exit normally")),
              30000,
            );
          }),
        ]);
      } finally {
        clearTimeout(timeout);
      }
    }
    const errors = await readFile(
      join(home, "main-process-errors.log"),
      "utf8",
    );
    assert.equal(
      errors.trim(),
      "",
      `Main-process errors during shutdown:\n${errors}`,
    );
  }
}
try {
  await launch();
  assert.equal(
    await application.evaluate(({ app }) => app.getPath("userData")),
    join(home, ".yomni/runtime/electron"),
  );
  await expect(
    page.getByText(/默认会话目录|Default conversation directory/, {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByText(/浏览器缓存|Browser cache/, { exact: true }),
  ).toBeVisible();
  await capture("light");
  result.checks.push("fresh profile and public storage providers");
  const workspace = join(artifacts, "conversation-directory");
  await mkdir(workspace);
  await application.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, workspace);
  const row = page
    .locator(".storage-settings-row")
    .filter({ hasText: /默认会话目录|Default conversation directory/ });
  await row.getByRole("button", { name: /更改|Change/ }).click();
  await capture("change-dialog");
  await page.getByRole("button", { name: /^(继续|Continue)$/ }).click();
  await expect(row.getByText(workspace, { exact: true })).toBeVisible();
  result.checks.push(
    "native picker changes the default conversation directory",
  );
  await row.getByRole("button", { name: /^(重置|Reset)$/ }).click();
  await page.getByRole("button", { name: /^(继续|Continue)$/ }).click();
  await expect(row.getByText(workspace, { exact: true })).toHaveCount(0);
  result.checks.push("reset default conversation directory");
  const content = join(home, ".yomni/data/plugins/storage/yomni.content");
  await mkdir(join(content, "resources/acceptance"), { recursive: true });
  await writeFile(
    join(content, "resources/acceptance/image.bin"),
    Buffer.alloc(400),
  );
  await mkdir(join(content, "attachments/acceptance"), { recursive: true });
  await writeFile(
    join(content, "attachments/acceptance/data"),
    Buffer.alloc(600),
  );
  await page.getByRole("button", { name: /^(刷新|Refresh)$/ }).click();
  const images = page
    .locator(".storage-settings-row")
    .filter({ hasText: /^(图片|Images)/ });
  await expect(images).toContainText("400 B");
  await images.getByRole("button", { name: /清理|Clear/ }).click();
  await capture("clear-dialog");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  assert.equal(
    (await stat(join(content, "resources/acceptance/image.bin"))).size,
    400,
  );
  await images.getByRole("button", { name: /清理|Clear/ }).click();
  await page.getByRole("button", { name: /^(清理|Clear)$/ }).click();
  await expect(images).toContainText("0 B");
  assert.equal(
    (await stat(join(content, "attachments/acceptance/data"))).size,
    600,
  );
  result.checks.push(
    "Escape cancels cleanup; image cleanup preserves attachments",
  );
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await capture("dark");
  await resizeNativeWorkbench(application, page, 640, 760);
  await capture("narrow-dark");
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  result.checks.push(
    "light/dark and narrow layouts without horizontal overflow",
  );
  const destination = join(artifacts, "relocated-profile");
  await mkdir(destination);
  await application.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, destination);
  await page
    .locator(".storage-settings-row")
    .filter({ hasText: /应用资料目录|Application data directory/ })
    .getByRole("button", { name: /更改|Change/ })
    .click();
  await page.getByRole("button", { name: /^(继续|Continue)$/ }).click();
  await expect
    .poll(
      async () =>
        readFile(join(home, "relaunch-requested"), "utf8").catch(() => null),
      { timeout: 60000 },
    )
    .toBe("requested");
  await stop();
  await launch("after-restart");
  assert.equal(
    JSON.parse(await readFile(join(home, ".yomni-location.json"), "utf8")).path,
    destination,
  );
  assert.equal(
    await application.evaluate(({ app }) => app.getPath("userData")),
    join(destination, "runtime/electron"),
  );
  await expect(
    page
      .locator(".storage-settings-row")
      .filter({ hasText: /应用资料目录|Application data directory/ })
      .getByText(destination, { exact: true }),
  ).toBeVisible();
  assert.equal(
    (
      await stat(
        join(
          destination,
          "data/plugins/storage/yomni.content/attachments/acceptance/data",
        ),
      )
    ).size,
    600,
  );
  await capture("relocated");
  result.checks.push(
    "graceful relocation and restart preserve account and attachments",
  );
  assert.equal(result.pageErrors.length, 0, result.pageErrors.join("\n"));
  result.passed = true;
} finally {
  try {
    await stop();
  } catch (error) {
    result.passed = false;
    throw error;
  } finally {
    await writeFile(
      join(artifacts, "result.json"),
      JSON.stringify(result, null, 2),
    );
    await auth.close();
  }
  console.log(JSON.stringify(result, null, 2));
}
