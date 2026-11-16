import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { nativeContributionCall, workbenchPage } from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const artifacts = join(
  host,
  "artifacts/desktop",
  `no-default-project-${Date.now()}`,
);
const profile = join(artifacts, "profile");
await mkdir(profile, { recursive: true });
const oldCatalog = join(
  profile,
  "data/plugins/storage/yomni.app-projects/projects.json",
);
await mkdir(dirname(oldCatalog), { recursive: true });
await writeFile(oldCatalog, "unused previous catalog");
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
const configFile = join(artifacts, "default.yml");
await writeFile(configFile, stringify(config));
const plugins = await prepareBundledPlugins();
const env = {
  ...process.env,
  YOMNI_DATA_DIR: profile,
  YOMNI_TEST_DATA: profile,
  YOMNI_DEFAULT_CONFIG: configFile,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
for (const key of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_CONFIG",
  "YOMNI_CONFIG",
  "YOMNI_DEV_BRIDGE_DIR",
])
  delete env[key];
const report = {
  artifacts,
  passed: false,
  errors: [],
  screenshots: [],
  checks: [],
};
let application, page;
const call = (alias, method, input = {}) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
  );
const catalog = () => call("projects", "list");
async function capture(name) {
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(artifacts, `${name}.png`) });
  report.screenshots.push(`${name}.png`);
}
async function launch() {
  application = await electron.launch({
    args: [join(host, "tests/desktop/bootstrap.mjs")],
    cwd: host,
    env,
    timeout: 60000,
  });
  application.process().stderr.on("data", (data) => {
    void writeFile(join(artifacts, "stderr.log"), data, { flag: "a" });
  });
  page = await workbenchPage(application);
  page.on("pageerror", (error) => report.errors.push(error.message));
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
}
async function close() {
  await application
    .evaluate(({ app }) => setTimeout(() => app.exit(0), 30))
    .catch(() => {});
  const child = application.process();
  await Promise.race([
    application.close().catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, 4000)),
  ]);
  if (child.exitCode === null) child.kill();
  application = undefined;
}
try {
  await launch();
  assert.deepEqual(await catalog(), { activeId: "", items: [] });
  await expect(page.locator(".project-tree")).toHaveCount(0);
  await expect(page.locator(".composer-project-picker")).toContainText(
    /\u9009\u62e9\u9879\u76ee|Select project/,
  );
  for (const [theme, width] of [
    ["light", 1080],
    ["dark", 680],
  ]) {
    await call("appearance", "setMode", { mode: theme });
    await resizeNativeWorkbench(application, page, width, 740);
    await page.locator(".composer-project-picker button").first().click();
    await expect(page.locator(".composer-project-options")).not.toContainText(
      /\u9ed8\u8ba4\u9879\u76ee|Default/,
    );
    await expect(
      page.locator(".composer-project-options").getByRole("menuitem", {
        name: /\u6dfb\u52a0\u9879\u76ee|Add project/,
      }),
    ).toBeVisible();
    await capture(`empty-${theme}-${width}`);
    await page.keyboard.press("Escape");
    await expect(page.locator(".composer-project-options")).toHaveCount(0);
  }
  assert.equal(await readFile(oldCatalog, "utf8"), "unused previous catalog");
  report.checks.push(
    "Fresh startup has an empty catalog and usable project menu in both themes and widths",
  );
  await resizeNativeWorkbench(application, page, 1080, 740);
  await call("appearance", "setMode", { mode: "light" });
  for (const name of ["Default", "Scratch"]) {
    await page.locator(".composer-project-picker button").first().click();
    await page
      .locator(".composer-project-options")
      .getByRole("menuitem", { name: /\u6dfb\u52a0\u9879\u76ee|Add project/ })
      .click();
    await page
      .getByRole("button", {
        name: /^(\u521b\u5efa\u9879\u76ee|Create project)$/,
      })
      .click();
    await page
      .getByRole("textbox", {
        name: /^(\u9879\u76ee\u540d\u79f0|Project name)$/,
      })
      .fill(name);
    await page
      .getByRole("textbox", {
        name: /^(\u5b58\u653e\u4f4d\u7f6e|Save location)$/,
      })
      .fill(artifacts);
    await page
      .getByRole("textbox", {
        name: /^(\u9879\u76ee\u540d\u79f0|Project name)$/,
      })
      .press("Enter");
    await expect(
      page.locator(".project-select").filter({ hasText: name }),
    ).toBeVisible();
  }
  const populated = await catalog();
  assert.equal(populated.items.length, 2);
  assert(
    populated.items.every(
      (item) => item.source === "local" && item.id !== "default",
    ),
  );
  await capture("created-projects");
  for (const project of [...populated.items].reverse()) {
    await page
      .locator(`.project-tree[data-project-id="${project.id}"] .project-select`)
      .click({ button: "right" });
    await expect(
      page.getByRole("menuitem", {
        name: /^(\u79fb\u9664\u9879\u76ee|Remove project)$/,
      }),
    ).toBeEnabled();
    await capture(`remove-menu-${project.name}`);
    await page
      .getByRole("menuitem", {
        name: /^(\u79fb\u9664\u9879\u76ee|Remove project)$/,
      })
      .click();
    await page
      .locator(".project-remove-dialog")
      .getByRole("button", {
        name: /^(\u79fb\u9664\u9879\u76ee|Remove project)$/,
      })
      .click();
    await expect(
      page.locator(`.project-tree[data-project-id="${project.id}"]`),
    ).toHaveCount(0);
  }
  assert.deepEqual(await catalog(), { activeId: "", items: [] });
  await expect(page.locator(".composer-project-picker")).toContainText(
    /\u9009\u62e9\u9879\u76ee|Select project/,
  );
  await capture("removed-last-project");
  report.checks.push(
    "Real project creation and removal allow an ordinary project named Default and removing the last project",
  );
  await close();
  await launch();
  assert.deepEqual(await catalog(), { activeId: "", items: [] });
  await expect(page.locator(".project-tree")).toHaveCount(0);
  await capture("reopened-empty");
  report.checks.push(
    "Restart keeps the catalog empty without recreating a default project",
  );
  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  report.exception = String(error.stack ?? error);
  if (page) {
    report.body = await page
      .locator("body")
      .innerText()
      .catch(() => "");
    await capture("failure").catch(() => {});
  }
  process.exitCode = 1;
} finally {
  if (application) await close();
  await writeFile(
    join(artifacts, "report.json"),
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
}

process.exit(process.exitCode ?? 0);
