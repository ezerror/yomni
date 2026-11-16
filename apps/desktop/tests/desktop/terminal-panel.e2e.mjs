import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "yomni-terminal-panel-"));
await writeFile(
  join(data, "plugins.json"),
  JSON.stringify({
    installed: [],
    global: { "yomni.terminal": true },
    projects: {},
  }),
);
let application;
try {
  application = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      YOMNI_TEST_DATA: data,
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await application.firstWindow();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "终端设置", exact: true }).click();
  await expect
    .poll(() => application.context().pages().length)
    .toBeGreaterThan(1);
  let guest;
  await expect
    .poll(async () => {
      for (const candidate of application.context().pages()) {
        if (
          candidate.url().includes("yomni-plugin-ui://") &&
          (await candidate.getByText("智能体环境", { exact: true }).count())
        ) {
          guest = candidate;
          return true;
        }
      }
      return false;
    })
    .toBe(true);
  assert.ok(guest, "terminal settings frontend should mount");
  await expect(guest.getByText("智能体环境", { exact: true })).toBeVisible();
  await expect(guest.getByText("集成终端", { exact: true })).toBeVisible();
  await expect(guest.locator("datalist")).toHaveCount(0);
  await expect(guest.getByText("已检测到的终端", { exact: true })).toHaveCount(
    0,
  );
  await guest.locator('button[aria-haspopup="listbox"]').click();
  await expect
    .poll(() => guest.locator(".shell-picker__menu [role=option]").count())
    .toBeGreaterThan(2);
  await expect(guest.getByRole("button", { name: "浏览" })).toBeVisible();
  await expect(
    guest.getByRole("button", { name: "浏览" }).locator("svg"),
  ).toBeVisible();
  await guest
    .locator(".shell-picker__menu [role=option]")
    .nth(1)
    .evaluate((element) => element.click());
  await expect(guest.locator(".shell-picker__menu")).toHaveCount(0);
  await page.getByRole("button", { name: "返回对话", exact: true }).click();

  await page.getByRole("button", { name: "切换侧栏", exact: true }).click();
  await expect(page.locator(".panel-launcher")).toContainText("终端");
  await page
    .locator(".panel-launcher button")
    .filter({ hasText: "终端" })
    .click();
  await expect
    .poll(() =>
      application.evaluate(
        ({ webContents }) =>
          webContents
            .getAllWebContents()
            .filter((item) => item.getURL().startsWith("yomni-plugin-ui://"))
            .length,
      ),
    )
    .toBeGreaterThan(0);
  const terminalState = await application.evaluate(async ({ webContents }) => {
    const guest = webContents
      .getAllWebContents()
      .find((item) => item.getURL().startsWith("yomni-plugin-ui://"));
    if (!guest) return null;
    return guest.executeJavaScript(
      `({ terminal: !!document.querySelector('.xterm'), error: document.querySelector('.terminal-error')?.textContent || '' })`,
    );
  });
  assert.equal(
    terminalState?.terminal,
    true,
    "terminal panel should mount xterm",
  );
  assert.equal(
    terminalState?.error,
    "",
    "terminal panel should create its PTY",
  );
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await expect(page.locator(".settings-workspace")).toBeVisible();
  await expect(page.locator(".panel-dock")).toBeVisible();
  await expect(page.locator(".panel-tab")).toContainText("终端");
  await page.getByRole("button", { name: "返回对话", exact: true }).click();
  await expect(page.locator(".panel-dock")).toBeVisible();

  await page.getByRole("button", { name: "新建面板" }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "终端" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  const separator = page.getByRole("separator", { name: "调整面板宽度" });
  const bounds = await separator.boundingBox();
  assert.ok(bounds, "panel resize handle should be visible");
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 20);
  await page.mouse.down();
  await page.mouse.move(bounds.x - 80, bounds.y + 20, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator(".panel-dock")).toBeVisible();

  await page.getByRole("button", { name: "关闭标签" }).click();
  await expect(page.locator(".panel-tab")).toHaveCount(0);
  await page.waitForTimeout(500);
  assert.equal(
    page.isClosed(),
    false,
    "closing a terminal must keep the app alive",
  );
  assert.deepEqual(errors, []);
  console.log(
    "Terminal panel passed: settings, menu, resize, ConPTY, xterm and safe close.",
  );
} finally {
  await application?.close();
  await rm(data, { recursive: true, force: true });
}
