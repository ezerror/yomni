import { writePluginPackage } from "../../../../tools/test-plugin-package.mjs";
import { setupAdministrator } from "./account-pages.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-install-prompt-"));
const plugin = join(data, "fixture");
await mkdir(plugin);
await writePluginPackage(join(plugin), {
  apiVersion: 1,
  id: "test.install-prompt",
  name: "安装询问测试",
  version: "1.0.0",
  main: "index.cjs",
  permissions: [],
});
await writeFile(
  join(plugin, "index.cjs"),
  "module.exports = { activate() {} };",
);
const evidence = resolve("../../output/plugin-install-prompt");
await mkdir(evidence, { recursive: true });
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
  args: [resolve("core/tests/desktop/bootstrap.mjs")],
  env,
});
try {
  let page = await app.firstWindow();
  page = await setupAdministrator(app, page, {
    username: "owner",
    displayName: "测试用户",
    password: "owner-password-123",
  });
  await page
    .locator(".activity-bar")
    .getByRole("button", { name: "插件", exact: true })
    .click();
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, plugin);
  const importPlugin = async () => {
    await page.locator(".extension-add > button").click();
    await page
      .locator(".extension-add-menu")
      .getByRole("button", { name: /导入本地插件/ })
      .click();
    await expect(
      page.getByRole("dialog", { name: "插件安装完成" }),
    ).toBeVisible();
  };
  await importPlugin();
  await page.screenshot({ path: join(evidence, "installed-prompt.png") });
  await page.getByRole("button", { name: "暂不开启", exact: true }).click();
  const status = () =>
    page.evaluate(async () =>
      (await window.modera.plugins.list(null)).plugins.find(
        (p) => p.manifest.id === "test.install-prompt",
      ),
    );
  expect((await status()).globalEnabled).toBe(false);
  await page.evaluate(() =>
    window.modera.plugins.remove("test.install-prompt"),
  );
  await importPlugin();
  await page.getByRole("button", { name: "立即开启", exact: true }).click();
  const trust = page.getByRole("dialog");
  await expect(trust).toBeVisible();
  await trust.getByRole("button", { name: /信任并启用|确认/ }).click();
  await expect.poll(async () => (await status()).globalEnabled).toBe(true);
  await page.screenshot({ path: join(evidence, "enabled.png") });
  await app.evaluate(({ dialog }) => {
    dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
  });
  await page.locator(".extension-add > button").click();
  await page
    .locator(".extension-add-menu")
    .getByRole("button", { name: /导入本地插件/ })
    .click();
  await expect(page.getByRole("dialog", { name: "插件安装完成" })).toHaveCount(
    0,
  );
  console.log(`Plugin installation prompt passed: ${evidence}`);
} finally {
  await app.close();
}
