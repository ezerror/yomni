import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-vendor-ui-"));
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => Boolean(window.modera));
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "模型", exact: true })
    .click();
  await page.getByRole("tab", { name: "厂商账户", exact: true }).click();
  await expect(page.getByRole("heading", { name: "厂商账户" })).toBeVisible();
  await page.getByRole("button", { name: "连接账户" }).click();
  const picker = page.getByRole("dialog", { name: "连接厂商账户" });
  await expect(picker).toBeVisible();
  await expect(
    picker.getByRole("button", { name: /OpenAI \(ChatGPT Plus\/Pro\)/ }),
  ).toBeVisible();
  await expect(picker.getByRole("button", { name: /Anthropic/ })).toBeVisible();
  const providers = await page.evaluate(() =>
    window.modera.vendorAccounts.list(),
  );
  expect(providers.length).toBeGreaterThanOrEqual(7);
  console.log(
    "Vendor account picker and provider catalog passed (no live sign-in).",
  );
} finally {
  await app?.close();
}
