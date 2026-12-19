import { _electron as electron, expect } from "@playwright/test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { localAuthFixture } from "./local-auth-fixture.mjs";
import { prepareAccount, workbenchPage } from "./native-services.mjs";

const data = await mkdtemp(join(tmpdir(), "yomni-approval-ui-"));
const settings = join(data, "data/plugins/storage/yomni.agent-tools");
const preferences = join(settings, "tools.json");
await mkdir(settings, { recursive: true });
await writeFile(
  preferences,
  JSON.stringify({
    mode: "ask",
    scopes: {},
    enabled: {},
    remembered: [
      {
        id: "example",
        name: "test_tool",
        title: "Example permission",
        kind: "legacy",
        scope: "session",
        scopeId: "example",
        scopeKey: "demo",
      },
    ],
  }),
);
const state = async () => JSON.parse(await readFile(preferences, "utf8"));
const savedMode = async () => (await state()).mode;
const plugins = await prepareBundledPlugins();
const config = parse(await readFile("config/default.yml", "utf8"));
const auth = await localAuthFixture();
const configFile = join(data, "fixture.yml");
const env = {
  ...process.env,
  YOMNI_DEFAULT_CONFIG: configFile,
  YOMNI_DATA_DIR: data,
  YOMNI_TEST_DATA: data,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
for (const key of [
  "YOMNI_DEV_PRODUCTION_DATA",
  "YOMNI_CONFIG",
  "YOMNI_DEV_BRIDGE_DIR",
  "ELECTRON_RUN_AS_NODE",
])
  delete env[key];
let app, page;
const trigger = () => page.locator(".approval-mode-trigger:visible");
const launch = async () => {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env,
    timeout: 60000,
  });
  page = await workbenchPage(app);
  await prepareAccount(page, auth.credentials);
  await expect(trigger()).toBeVisible({ timeout: 45000 });
};
const confirmation = () =>
  page.getByRole("dialog", { name: /Enable full access|要开启完全访问权限/ });
const choose = async (name) => {
  await trigger().click();
  await page
    .locator(".approval-mode-popover")
    .getByRole("menuitemradio", { name })
    .click();
};
const generalMode = () =>
  page
    .locator(".settings-content")
    .getByRole("combobox", { name: /Default approval mode|默认批准模式/ });
const grants = () => page.locator(".settings-content .tool-approval-form");
const openSettings = async () => {
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("yomni.open-settings")),
  );
  await expect(generalMode()).toBeVisible({ timeout: 15000 });
};
const full = /Full access|完全访问/;
const smart = /Approve low-risk|帮我批准/;
try {
  config.profiles.default.plugins["yomni.user-accounts"].config = auth.config;
  await writeFile(configFile, stringify(config));
  await launch();
  await choose(smart);
  await expect.poll(savedMode).toBe("smart");
  await choose(full);
  await confirmation()
    .getByRole("button", { name: /Cancel|取消/ })
    .click();
  await expect(trigger()).toContainText(smart);
  await expect.poll(savedMode).toBe("smart");

  await openSettings();
  await expect(generalMode()).toContainText(smart);
  await expect(grants()).toContainText("· 1");
  await grants()
    .getByRole("button", { name: /Manage|管理/ })
    .click();
  const rows = page.locator(".approval-detail-row");
  await expect(rows).toHaveCount(1);
  await rows.getByRole("button").click();
  await expect(rows).toHaveCount(0);
  await expect.poll(async () => (await state()).remembered).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(page.locator(".approval-dialog-body")).toBeHidden();
  await expect(grants()).toContainText("· 0");

  for (const action of [/Cancel|取消/, /Confirm|确认/]) {
    await generalMode().click();
    await page.getByRole("option", { name: full }).click();
    await expect(confirmation()).toBeVisible();
    await expect.poll(savedMode).toBe("smart");
    await confirmation().getByRole("button", { name: action }).click();
    await expect(confirmation()).toBeHidden();
  }
  await expect.poll(savedMode).toBe("full");
  await expect(generalMode()).toContainText(full);
  await app.close();
  app = undefined;
  await launch();
  await expect(trigger()).toContainText(full);
  await openSettings();
  await expect(generalMode()).toContainText(full);
  await expect(grants()).toContainText("· 0");
  await expect.poll(savedMode).toBe("full");
  console.log("Approval mode and remembered approvals passed", data);
} finally {
  await app?.close();
  await auth.close();
}
