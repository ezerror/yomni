import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron, expect } from "@playwright/test";
import { setupAdministrator } from "./account-pages.mjs";

const data = await mkdtemp(join(tmpdir(), "yomni-storage-ui-"));
const application = await electron.launch({
  args: [resolve(".")],
  env: { ...process.env, YOMNI_DATA_DIR: data, ELECTRON_RENDERER_URL: "" },
});
try {
  let page = await application.firstWindow();
  page = await setupAdministrator(application, page, {
    username: "storage-test",
    displayName: "Storage",
    password: "storage-test-only",
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.getByRole("button", { name: "账户菜单", exact: true }).click();
  await page.getByRole("menuitem", { name: /^设置/ }).click();
  await page.getByRole("button", { name: "存储", exact: true }).click();
  await expect(page.getByRole("heading", { name: "存储空间" })).toBeVisible();
  await expect(page.getByRole("img", { name: "存储空间分类占用" })).toBeVisible(
    { timeout: 30000 },
  );
  await expect(
    page.getByRole("button", { name: "刷新", exact: true }),
  ).toBeEnabled();
  const before = await page.evaluate(
    async () =>
      (await window.yomni.storage.read()).usage.categories.find(
        (x) => x.category === "cache",
      ).bytes,
  );
  await mkdir(join(data, "cache"), { recursive: true });
  await writeFile(join(data, "cache", "storage-test.bin"), Buffer.alloc(2048));
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await expect
    .poll(
      async () =>
        page.evaluate(async () => {
          const v = await window.yomni.storage.read();
          return v.status === "ready"
            ? v.usage.categories.find((x) => x.category === "cache").bytes
            : -1;
        }),
      { timeout: 30000 },
    )
    .toBe(before + 2048);
  await expect(
    page.locator(".yomni-storage-bar-legend li").filter({ hasText: "缓存" }),
  ).toContainText("2 KB", { timeout: 30000 });
  await expect(
    page.getByRole("button", { name: "刷新", exact: true }),
  ).toBeEnabled();
  for (const [theme, label] of [
    ["light", "浅色"],
    ["dark", "深色"],
  ]) {
    await page.getByRole("button", { name: "账户菜单", exact: true }).click();
    await page.getByRole("menuitem", { name: "外观", exact: true }).hover();
    await page.getByRole("menuitem", { name: "明暗模式", exact: true }).hover();
    await page.getByRole("menuitem", { name: label, exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(page.locator(".desktop-settings-ui")).toHaveAttribute(
      "data-theme",
      theme,
    );
    await expect(page.locator(".yomni-storage-bar-track")).toBeVisible();
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(data, `storage-${theme}.png`) });
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, profile: data }));
} finally {
  await application.close();
}
