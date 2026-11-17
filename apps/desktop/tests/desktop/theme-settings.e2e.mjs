import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "yomni-theme-settings-"));
const artifacts = resolve("artifacts/desktop", `theme-settings-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
const env = {
  ...process.env,
  YOMNI_TEST_DATA: data,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
  args: [resolve("tests/desktop/bootstrap.mjs")],
  env,
});
try {
  const page = await app.firstWindow();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "主题设置", exact: true }).click();
  const settings = page.locator(".theme-settings-stack");
  const sidebarColors = await page.evaluate(() => {
    const nav = document.querySelector(".settings-nav");
    const reference = document.createElement("div");
    reference.style.backgroundColor = "var(--navigation-sidebar-surface)";
    nav.appendChild(reference);
    const colors = [
      getComputedStyle(nav).backgroundColor,
      getComputedStyle(reference).backgroundColor,
    ];
    reference.remove();
    return colors;
  });
  assert.equal(sidebarColors[0], sidebarColors[1]);

  await expect(page.locator(".yomni-settings-workspace-topbar")).toHaveCount(0);
  const typography = page.getByRole("combobox", {
    name: "界面字体",
    exact: true,
  });
  await expect(typography).toBeVisible();
  assert.equal(
    await typography.evaluate(
      (el) => getComputedStyle(el.closest(".yomni-form-item")).flexDirection,
    ),
    "row",
  );
  await expect(
    settings.getByRole("combobox", { name: "浅色主题", exact: true }),
  ).toBeVisible();
  await expect(
    settings.getByRole("combobox", { name: "深色主题", exact: true }),
  ).toBeVisible();
  await expect(settings.locator(".theme-card")).toHaveCount(0);
  await expect(settings.locator(".theme-palette-accent").first()).toHaveCSS(
    "background-color",
    "rgb(239, 102, 36)",
  );
  await expect(
    settings.getByRole("button", { name: "强调色", exact: true }),
  ).toBeVisible();
  await expect(
    settings.getByRole("button", { name: "背景色", exact: true }),
  ).toBeVisible();
  await expect(
    settings.getByRole("button", { name: "文字色", exact: true }),
  ).toBeVisible();
  for (const label of [
    "主题圆角",
    "高级设置",
    "行高",
    "面板间距",
    "对话宽度",
  ]) {
    await expect(settings.getByText(label, { exact: true })).toHaveCount(0);
  }
  await page.screenshot({
    path: join(artifacts, "theme-settings.png"),
    fullPage: true,
  });
  await settings
    .getByRole("combobox", { name: "显示模式", exact: true })
    .click();
  await page.getByRole("option", { name: "浅色", exact: true }).click();
  await settings
    .getByRole("combobox", { name: "浅色主题", exact: true })
    .click();
  for (const name of ["石墨紧凑", "暖色柔和", "白灰", "Codex Classic"]) {
    await expect(page.getByRole("option", { name, exact: true })).toHaveCount(
      0,
    );
  }
  await page.getByRole("option", { name: "Catppuccin", exact: true }).click();
  await expect(
    settings.getByRole("combobox", { name: "浅色主题", exact: true }),
  ).toContainText("Catppuccin");
  await expect
    .poll(() =>
      page
        .locator(".desktop-appearance")
        .evaluate((el) =>
          getComputedStyle(el).getPropertyValue("--yomni-page").trim(),
        ),
    )
    .toBe("#eff1f5");
  const layout = await settings.evaluate((el) => {
    const row = el.querySelector(".yomni-form-item");
    const panel = el.querySelector(".yomni-settings-panel");
    const group = el.querySelector(".yomni-settings-panel-body");
    return {
      width: el.getBoundingClientRect().width,
      shadow: getComputedStyle(panel).boxShadow,
      row: getComputedStyle(row).flexDirection,
      groupRadius: getComputedStyle(group).borderRadius,
    };
  });
  assert.ok(layout.width <= 768);
  assert.equal(layout.shadow, "none");
  assert.equal(layout.row, "row");
  assert.equal(layout.groupRadius, "16px");
  await page.screenshot({
    path: join(artifacts, "theme-light.png"),
    fullPage: true,
  });
  await settings
    .getByRole("combobox", { name: "深色主题", exact: true })
    .click();
  await page.getByRole("option", { name: "Dracula", exact: true }).click();
  await settings
    .getByRole("combobox", { name: "显示模式", exact: true })
    .click();
  await page.getByRole("option", { name: "深色", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect
    .poll(() =>
      page
        .locator(".desktop-appearance")
        .evaluate((el) =>
          getComputedStyle(el).getPropertyValue("--yomni-page").trim(),
        ),
    )
    .toBe("#282a36");
  await settings.getByRole("button", { name: "强调色", exact: true }).click();
  await expect(page.locator(".yomni-color-picker-content")).toBeVisible();
  await expect(
    settings.getByRole("button", { name: "恢复主题默认颜色", exact: true }),
  ).toHaveCount(0);
  await page
    .locator(".yomni-color-picker-content")
    .getByLabel("#6E49D8", { exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(
    settings
      .getByRole("combobox", { name: "深色主题", exact: true })
      .locator(".theme-palette-accent"),
  ).toHaveCSS("background-color", "rgb(110, 73, 216)");
  const reset = settings.getByRole("button", {
    name: "恢复主题默认颜色",
    exact: true,
  });
  await expect(reset).toBeVisible();
  await expect(
    page.locator(".theme-colors-panel .yomni-settings-panel-heading"),
  ).toContainText("恢复主题默认颜色");
  await reset.click();
  await expect(reset).toHaveCount(0);

  await page.keyboard.press("Escape");
  await page.screenshot({
    path: join(artifacts, "theme-dark.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "通用设置", exact: true }).click();
  await expect(
    page.getByRole("combobox", { name: "界面语言", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: join(artifacts, "general-dark.png"),
    fullPage: true,
  });
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setMinimumSize(480, 480),
  );
  await page.setViewportSize({ width: 500, height: 850 });
  await page.getByRole("button", { name: "主题设置", exact: true }).click();
  await expect(
    settings.getByRole("combobox", { name: "浅色主题", exact: true }),
  ).toBeVisible();
  assert.equal(
    await page
      .locator(".desktop-settings-ui")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
    true,
  );
  assert.equal(
    await settings
      .locator(".yomni-form-item")
      .first()
      .evaluate((el) => getComputedStyle(el).flexDirection),
    "column",
  );
  await page.screenshot({
    path: join(artifacts, "theme-narrow.png"),
    fullPage: true,
  });
  console.log(`Theme settings checks passed; screenshot: ${artifacts}`);
} finally {
  await app.close();
}
