import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setupAdministrator } from "./account-pages.mjs";

const data = await mkdtemp(join(tmpdir(), "yomni-computer-use-ui-"));
let app;
const guest = (code) =>
  app.evaluate(async ({ webContents, BrowserWindow }, code) => {
    const wc = webContents.getAllWebContents().find(
      (item) =>
        item.getURL().includes("settings.html") &&
        BrowserWindow.getAllWindows()
          .flatMap((window) => window.contentView.children)
          .some((view) => view.webContents === item && view.getVisible()),
    );
    return wc ? wc.executeJavaScript(code) : null;
  }, code);
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env: { ...process.env, YOMNI_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  let page = await app.firstWindow();
  page = await setupAdministrator(app, page, {
    username: "owner",
    displayName: "Computer Use Test",
    password: "owner-password-123",
  });
  await page
    .locator(".activity-bar")
    .getByRole("button", { name: "插件", exact: true })
    .click();
  await page.getByRole("textbox", { name: "搜索扩展" }).fill("电脑控制");
  const row = page.locator(".yomni-manage-item").filter({ hasText: "电脑控制" });
  await expect(row).toHaveCount(1);
  await expect(row.getByRole("switch")).toHaveAttribute(
    "aria-checked",
    "false",
  );
  await row.getByRole("switch").click();
  await page
    .getByRole("dialog", { name: "全局启用“电脑控制”？" })
    .getByRole("button", { name: "全局启用" })
    .click();
  await expect
    .poll(
      async () =>
        await page.evaluate(
          async () =>
            (await window.yomni.plugins.list(null)).plugins.find(
              (item) => item.manifest.id === "yomni.computer-use",
            )?.state,
        ),
    )
    .toBe("active");
  await expect(row.getByRole("switch")).toHaveAttribute("aria-checked", "true");
  await expect
    .poll(
      async () =>
        await page.evaluate(
          async () =>
            (await window.yomni.plugins.list(null)).plugins.find(
              (item) => item.manifest.id === "yomni.computer-use",
            )?.globalEnabled,
        ),
    )
    .toBe(true);

  await page.getByRole("button", { name: "账户菜单", exact: true }).click();
  await page.getByRole("menuitem", { name: /^设置/ }).click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "电脑控制", exact: true })
    .click();
  await expect
    .poll(() => guest("document.querySelector('h1')?.textContent"))
    .toBe("电脑控制");
  await expect
    .poll(() => guest("document.body.innerText.includes('安装驱动')"))
    .toBe(true);
  await expect
    .poll(() => guest("document.body.innerText.includes('允许前台输入')"))
    .toBe(true);
  await guest(
    "[...document.querySelectorAll('button')].find((button) => button.textContent.includes('停止所有操作')).click()",
  );
  await expect
    .poll(() => guest("document.body.innerText.includes('恢复使用')"))
    .toBe(true);
  await guest(
    "[...document.querySelectorAll('button')].find((button) => button.textContent.includes('恢复使用')).click()",
  );
  await expect
    .poll(() => guest("document.body.innerText.includes('停止所有操作')"))
    .toBe(true);
  console.log(
    "PASS: bundled Computer Use enables from Plugins and its Settings control page works.",
  );
} finally {
  await app?.close();
  await rm(data, { recursive: true, force: true });
}
