import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-settings-presentation-"));
const artifacts = resolve(
  "artifacts/desktop",
  `settings-presentation-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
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
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 900 });
  const open = () =>
    page.getByRole("button", { name: "设置", exact: true }).click();
  const choose = async (name) => {
    await page
      .getByRole("combobox", { name: "设置打开方式", exact: true })
      .click();
    await page.getByRole("option", { name, exact: true }).click();
  };
  await open();
  await expect(
    page.getByRole("combobox", { name: "设置打开方式", exact: true }),
  ).toContainText("页面");
  await choose("弹窗");
  await expect(page.locator(".settings-dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "主页", exact: true }).click();
  await open();
  const dialog = page.getByRole("dialog", { name: "设置", exact: true });
  await expect(dialog).toBeVisible();
  await expect(page.locator(".workbench-home")).not.toHaveAttribute("hidden");
  await expect(
    dialog.getByRole("combobox", { name: "设置打开方式", exact: true }),
  ).toContainText("弹窗");
  await page.screenshot({ path: join(artifacts, "general-modal.png") });
  await dialog.getByRole("button", { name: "主题设置", exact: true }).click();
  await expect(
    dialog.getByRole("combobox", { name: "浅色主题", exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: join(artifacts, "theme-modal.png") });
  await dialog.getByRole("combobox", { name: "显示模式", exact: true }).click();
  await page.getByRole("option", { name: "深色", exact: true }).click();
  await expect(page.locator(".desktop-appearance")).toHaveAttribute(
    "data-theme",
    "dark",
  );
  await expect(
    dialog.getByRole("button", { name: "关闭", exact: true }),
  ).toBeInViewport();
  expect(await dialog.evaluate((el) => el.scrollTop)).toBe(0);
  await page.screenshot({ path: join(artifacts, "dark-modal.png") });
  await dialog.getByRole("button", { name: "浏览器设置", exact: true }).click();
  await expect
    .poll(() =>
      app.evaluate(
        ({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()
            .flatMap((window) => window.contentView.children)
            .filter(
              (view) =>
                view.getVisible() &&
                view.webContents.getURL().includes("settings.html"),
            ).length,
      ),
    )
    .toBeGreaterThan(0);
  const pluginFits = await app.evaluate(({ BrowserWindow }) => {
    const view = BrowserWindow.getAllWindows()
      .flatMap((window) => window.contentView.children)
      .find(
        (view) =>
          view.getVisible() &&
          view.webContents.getURL().includes("settings.html"),
      );
    const bounds = view.getBounds();
    return (
      bounds.width > 0 && bounds.height > 0 && bounds.x > 50 && bounds.y > 100
    );
  });
  expect(pluginFits).toBe(true);
  // Focus a host control before testing the host dialog's Escape handling.
  await dialog.getByRole("button", { name: "通用设置", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".workbench-home")).toBeVisible();
  await open();
  await page.setViewportSize({ width: 620, height: 700 });
  const fits = await dialog.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return (
      rect.left >= 0 &&
      rect.right <= innerWidth &&
      rect.top >= 0 &&
      rect.bottom <= innerHeight &&
      el.scrollWidth <= el.clientWidth
    );
  });
  expect(fits).toBe(true);
  await page.screenshot({ path: join(artifacts, "narrow-modal.png") });
  await choose("页面");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await open();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("combobox", { name: "设置打开方式", exact: true }),
  ).toContainText("页面");
  await choose("弹窗");
  await page.reload();
  await open();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  console.log(
    `Settings presentation acceptance passed. Screenshots: ${artifacts}`,
  );
} finally {
  await app.close();
}
