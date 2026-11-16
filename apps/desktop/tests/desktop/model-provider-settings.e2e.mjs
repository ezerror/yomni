import { _electron as electron, expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  nativeContributionCall,
  prepareAccount,
  workbenchPage,
} from "./native-services.mjs";

const artifacts = resolve(
  "artifacts/desktop",
  `model-provider-settings-${Date.now()}`,
);
const data = join(artifacts, "profile");
await mkdir(data, { recursive: true });
const env = {
  ...process.env,
  YOMNI_TEST_DATA: data,
  YOMNI_DATA_DIR: data,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.YOMNI_PLUGINS_DIR;
delete env.YOMNI_TRUSTED_CORE_PLUGINS_DIR;
if (process.env.YOMNI_E2E_PLUGINS ?? process.env.YOMNI_E2E_PLUGINS) {
  env.YOMNI_PLUGINS_DIR =
    process.env.YOMNI_E2E_PLUGINS ?? process.env.YOMNI_E2E_PLUGINS;
  env.YOMNI_TRUSTED_CORE_PLUGINS_DIR =
    process.env.YOMNI_E2E_PLUGINS ?? process.env.YOMNI_E2E_PLUGINS;
  env.YOMNI_DEFAULT_CONFIG = resolve("config/default.yml");
}
const result = { artifacts, steps: [], errors: [] };
const logs = [];
let app, page;
async function capture(name) {
  await page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter(
          (animation) => animation.effect?.getTiming().iterations !== Infinity,
        )
        .map((animation) => animation.finished),
    ),
  );
  await page.screenshot({ path: join(artifacts, name) });
}
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env,
    timeout: 60000,
  });
  for (const stream of [app.process().stdout, app.process().stderr])
    stream?.on("data", (chunk) => logs.push(String(chunk)));
  page = await workbenchPage(app);
  page.on("pageerror", (error) => result.errors.push(error.message));
  await prepareAccount(page);
  await expect(page.locator(".composer textarea")).toBeEditable({
    timeout: 30000,
  });
  await page
    .getByRole("button", { name: /^(账户菜单|Account menu)$/ })
    .first()
    .click();
  await page
    .getByRole("menuitem", { name: /^(设置|Settings)(?:\s|$)/ })
    .click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: /^(模型|Models)$/ })
    .click();
  const settings = page.locator(".model-settings-view");
  const cli = settings.getByRole("tab", {
    name: /^(本地 CLI|本机 CLI|Local CLI)$/,
  });
  const accounts = settings.getByRole("tab", {
    name: /^(厂商账户|Provider accounts)$/,
  });
  await cli.click();
  await expect(settings).toContainText(
    /尚未添加本地 CLI|No local CLI connections/,
    { timeout: 20000 },
  );
  await expect(settings).not.toContainText(/Service binding|plugins:slot-call/);
  result.steps.push("Cold CLI catalog loads");
  await settings
    .getByRole("button", { name: /^(添加 CLI|Add CLI)$/ })
    .first()
    .click();
  const editor = page.getByRole("dialog").filter({
    has: page.getByRole("heading", { name: /^(本地 CLI|本机 CLI|Local CLI)$/ }),
  });
  await expect(editor.getByRole("combobox").first()).toBeEnabled();
  await expect(editor).not.toContainText(/Service binding|plugins:slot-call/);
  await capture("cli-editor.png");
  await page.keyboard.press("Escape");
  await accounts.click();
  await expect(settings).toContainText(
    /尚未连接厂商账户|No provider accounts connected|Connect an account/,
    { timeout: 20000 },
  );
  await expect(settings).not.toContainText(/Service binding|plugins:slot-call/);
  result.steps.push("Cold account catalog loads");
  await settings
    .getByRole("button", { name: /^(连接账户|Connect account)$/ })
    .first()
    .click();
  await expect(page.getByRole("dialog").last()).toContainText(
    /OpenAI|Anthropic/,
  );
  await capture("account-picker.png");
  await page.keyboard.press("Escape");
  await cli.click();
  await expect(settings).toContainText(
    /尚未添加本地 CLI|No local CLI connections/,
  );
  await capture("cli.png");
  await accounts.click();
  await expect(settings).not.toContainText(/Service binding|plugins:slot-call/);
  await capture("accounts.png");
  await page.evaluate(() =>
    window.yomniPlatform.services.call("appearance", "setMode", { mode: "dark" }),
  );
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await capture("accounts-dark.png");
  await cli.click();
  await expect(settings).toContainText(
    /尚未添加本地 CLI|No local CLI connections/,
  );
  await expect(settings).not.toContainText(/Service binding|plugins:slot-call/);
  await capture("cli-dark.png");
  expect(result.errors).toEqual([]);
  result.passed = true;
} catch (error) {
  result.failure = error.stack;
  process.exitCode = 1;
  if (page && !page.isClosed())
    await page
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
} finally {
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  await writeFile(join(artifacts, "host.log"), logs.join(""));
  console.log(JSON.stringify(result));
  if (app && app.process().exitCode === null && page && !page.isClosed()) {
    const closed = app.waitForEvent("close", { timeout: 20000 });
    void nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      "application",
      "quit",
    ).catch(() => {});
    await closed;
  } else if (app && app.process().exitCode === null) await app.close();
}
