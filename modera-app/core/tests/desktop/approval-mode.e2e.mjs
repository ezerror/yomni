import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-approval-ui-"));
const launch = () =>
  electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
let app;
try {
  app = await launch();
  let page = await app.firstWindow();
  await page.getByRole("button", { name: "批准模式" }).click();
  await expect(page.locator(".approval-mode-popover")).toBeVisible();
  await page
    .locator(".approval-mode-popover")
    .getByRole("button", { name: /帮我批准/ })
    .click();
  await expect
    .poll(() => page.evaluate(() => window.modera.approvals.mode()))
    .toBe("smart");
  await page.getByRole("button", { name: "批准模式" }).click();
  await page
    .locator(".approval-mode-popover")
    .getByRole("button", { name: /完全访问权限/ })
    .click();
  await expect(
    page.getByRole("dialog", { name: "要开启完全访问权限吗？" }),
  ).toBeVisible();
  await page
    .getByRole("dialog", { name: "要开启完全访问权限吗？" })
    .getByRole("button", { name: "取消" })
    .click();
  await expect
    .poll(() => page.evaluate(() => window.modera.approvals.mode()))
    .toBe("smart");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "批准模式" })).toContainText(
    "帮我批准",
  );
  await page.getByRole("combobox", { name: "批准模式" }).click();
  await page.getByRole("option", { name: "完全访问权限" }).click();
  await expect(
    page.getByRole("dialog", { name: "要开启完全访问权限吗？" }),
  ).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => window.modera.approvals.mode()))
    .toBe("smart");
  await page
    .getByRole("dialog", { name: "要开启完全访问权限吗？" })
    .getByRole("button", { name: "取消" })
    .click();
  await expect
    .poll(() => page.evaluate(() => window.modera.approvals.mode()))
    .toBe("smart");
  await page.getByRole("combobox", { name: "批准模式" }).click();
  await page.getByRole("option", { name: "完全访问权限" }).click();
  await page
    .getByRole("dialog", { name: "要开启完全访问权限吗？" })
    .getByRole("button", { name: "确认" })
    .click();
  await expect
    .poll(() => page.evaluate(() => window.modera.approvals.mode()))
    .toBe("full");
  await app.close();
  app = await launch();
  page = await app.firstWindow();
  await expect
    .poll(() => page.evaluate(() => window.modera.approvals.mode()))
    .toBe("full");
  await expect(page.getByRole("button", { name: "批准模式" })).toContainText(
    "完全访问权限",
  );
  console.log("Approval mode desktop flow passed", data);
} finally {
  await app?.close();
}
