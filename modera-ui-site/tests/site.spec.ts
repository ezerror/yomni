import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test("catalog pages have live demos and exact source", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  const guide = await page.request.get("/guides/design.md");
  expect(guide.ok()).toBe(true);
  expect(await guide.text()).toContain("当前组件实现未通过用户视觉验收");
  await page.goto("/#/guides/design");
  await expect(page.locator(".site-content")).toContainText(
    "当前组件实现未通过用户视觉验收",
  );
  const registry = await (await page.request.get("/registry.json")).json();
  for (const c of registry.components) {
    await page.goto(`/#/components/${c.id}`);
    await expect(
      page.getByRole("heading", { name: c.name, exact: true }),
    ).toBeVisible();
    await expect(page.locator(".live-preview")).not.toBeEmpty();
    await page.getByRole("button", { name: "代码", exact: true }).click();
    await expect(page.locator(".source-view")).toContainText("@modera/ui");
  }
  expect(errors).toEqual([]);
});
test("select keyboard and dialog focus restore", async ({ page }) => {
  await page.goto("/#/components/select");
  const select = page.getByRole("combobox", { name: "默认 Shell" });
  await select.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("option", { name: "PowerShell", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(
    page.getByRole("option", { name: "Git Bash", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(select).toContainText("Git Bash");
  await expect(select).toBeFocused();
  await page.goto("/#/components/dialog");
  const trigger = page.getByRole("button", { name: "打开弹窗" });
  await trigger.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "连接名称" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});
test("radio keyboard and approval failures remain pending", async ({
  page,
}) => {
  await page.goto("/#/components/segment");
  await page.getByRole("radio", { name: "跟随系统" }).focus();
  await page.keyboard.down("ArrowRight");
  await expect(page.getByRole("radio", { name: "自定义" })).toBeChecked();
  await page.keyboard.up("ArrowRight");
  await page.goto("/#/components/approval");
  await page.getByRole("switch", { name: "模拟动作失败" }).click();
  await page.getByRole("button", { name: "允许一次" }).click();
  await expect(page.getByRole("alert")).toContainText("操作未完成");
  await expect(page.getByRole("button", { name: "允许一次" })).toBeEnabled();
  await page.getByRole("switch", { name: "模拟动作失败" }).click();
  await page.getByRole("button", { name: "允许一次" }).click();
  await expect(page.locator(".mu-approval")).toContainText("已允许");
});
test("composer preserves IME and accepts deliberate submit", async ({
  page,
}) => {
  await page.goto("/#/components/message");
  const input = page.getByRole("textbox", { name: "消息" });
  await input.fill("输入法草稿");
  await input.dispatchEvent("keydown", {
    key: "Enter",
    code: "Enter",
    isComposing: true,
  });
  await expect(input).toHaveValue("输入法草稿");
  await input.press("Shift+Enter");
  await expect(input).toHaveValue("输入法草稿\n");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  await expect(
    page.getByRole("article", { name: "你", exact: true }),
  ).toContainText("输入法草稿");
});
test("recipe handles empty and failed detection without changing selection", async ({
  page,
}) => {
  await page.goto("/#/recipes/search");
  await page.getByRole("combobox", { name: "演示检测结果" }).click();
  await page.getByRole("option", { name: "检测失败", exact: true }).click();
  await page.getByRole("button", { name: "自动选择", exact: true }).click();
  await page.getByRole("button", { name: "检测可用浏览器" }).click();
  await expect(page.getByRole("alert")).toContainText("检测暂未完成");
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "自动选择", exact: true }),
  ).toBeVisible();
  await page.getByRole("combobox", { name: "演示检测结果" }).click();
  await page.getByRole("option", { name: "未找到浏览器", exact: true }).click();
  await page.getByRole("button", { name: "自动选择", exact: true }).click();
  await page.getByRole("button", { name: "检测可用浏览器" }).click();
  await expect(page.getByRole("dialog")).toContainText("未找到可用浏览器");
  await page.keyboard.press("Escape");
  await page.getByRole("combobox", { name: "演示检测结果" }).click();
  await page.getByRole("option", { name: "正常检测", exact: true }).click();
  await page.getByRole("button", { name: "自动选择", exact: true }).click();
  await page.getByRole("button", { name: "检测可用浏览器" }).click();
  await page.getByRole("button", { name: /Microsoft Edge/ }).click();
  await expect(
    page.getByRole("button", { name: "Microsoft Edge", exact: true }),
  ).toBeVisible();
});
test("theme reaches portals, accessibility and responsive layouts", async ({
  page,
}, info) => {
  await page.goto("/#/components/dialog");
  await page.getByRole("combobox", { name: "站点主题" }).click();
  await page.getByRole("option", { name: "深色", exact: true }).click();
  await page.getByRole("button", { name: "打开弹窗" }).click();
  expect(
    await page
      .getByRole("dialog")
      .evaluate((e) => getComputedStyle(e).backgroundColor),
  ).toBe("rgb(34, 37, 42)");
  await expect(page.getByRole("dialog")).toBeVisible();
  const a11y = await new AxeBuilder({ page }).analyze();
  expect(
    a11y.violations.map((v) => ({
      id: v.id,
      targets: v.nodes.map((n) => n.target),
    })),
  ).toEqual([]);
  await page.screenshot({
    path: info.outputPath("dark-dialog.png"),
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await page.goto("/");
  await page.getByRole("combobox", { name: "站点主题" }).click();
  await page.getByRole("option", { name: "浅色", exact: true }).click();
  await page.screenshot({
    path: info.outputPath("desktop.png"),
    fullPage: true,
  });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#/recipes/search");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: info.outputPath(`recipe-${width}.png`),
      fullPage: true,
    });
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/#/components/tool");
  await page.getByRole("combobox", { name: "演示执行状态" }).click();
  await page.getByRole("option", { name: "执行中", exact: true }).click();
  expect(
    await page
      .locator(".mu-tool .mu-spin")
      .evaluate((e) => getComputedStyle(e).animationName),
  ).toBe("none");
});
