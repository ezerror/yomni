import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:http";

const data = await mkdtemp(join(tmpdir(), "modera-surface-capacity-"));
let app;
const surfaceErrors = [];
// Electron's inspector can collect evaluation promises during guest creation.
// Retry only that transport failure through expect.poll, never application errors.
async function inspect(callback) {
  try {
    return await app.evaluate(callback);
  } catch (error) {
    if (String(error).includes("Resulting promise was garbage collected"))
      return -1;
    throw error;
  }
}
const server = createServer((_req, res) =>
  res.end("<html><body>Capacity fixture</body></html>"),
);
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${server.address().port}/`;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await app.firstWindow();
  app.process().stderr.on("data", (chunk) => {
    const message = String(chunk);
    if (
      /Frontend request rate exceeded|Plugin surface capacity reached|Too many plugin surfaces/.test(
        message,
      )
    )
      surfaceErrors.push(message);
    if (/Error|Exception|FATAL/.test(message)) process.stderr.write(message);
  });
  await page.evaluate(async (url) => {
    const api = window.modera.plugins;
    const ticket = await api.prepareEnable("modera.browser", null, true);
    await api.setEnabled("modera.browser", null, true, ticket.value.token);
    const config = await api.config("modera.browser", null);
    await api.saveConfig({
      id: "modera.browser",
      projectId: null,
      revision: config.revision,
      overrides: { ...config.overrides, startPage: url },
    });
  }, url);
  await page.getByRole("button", { name: "切换侧栏", exact: true }).click();
  await page
    .locator(".panel-launcher button")
    .filter({ hasText: "浏览器" })
    .click();
  await expect(page.locator(".panel-tab")).toHaveCount(1);
  const guests = async () => {
    try {
      return await app.evaluate(
        ({ webContents }) =>
          webContents
            .getAllWebContents()
            .filter(
              (w) =>
                w.getURL().startsWith("df-plugin-ui:") &&
                !w.getURL().includes("settings.html"),
            ).length,
      );
    } catch (error) {
      if (String(error).includes("Resulting promise was garbage collected"))
        return -1;
      throw error;
    }
  };
  await expect.poll(guests).toBe(1);
  for (let i = 2; i <= 12; i++) {
    await page.getByRole("button", { name: "新建面板", exact: true }).click();
    await page.getByRole("menuitem", { name: "浏览器", exact: true }).click();
    await expect(page.locator(".panel-tab")).toHaveCount(i);
    await expect.poll(guests).toBe(i);
  }
  await page.getByRole("button", { name: "设置", exact: true }).click();
  for (let i = 0; i < 3; i++) {
    await page
      .locator(".settings-nav")
      .getByRole("button", { name: "浏览器设置", exact: true })
      .click();
    await expect
      .poll(() =>
        inspect(
          ({ webContents }) =>
            webContents
              .getAllWebContents()
              .filter((w) => w.getURL().includes("settings.html")).length,
        ),
      )
      .toBe(1);
    await expect(page.locator(".plugin-frontend-error")).toHaveCount(0);
    await page
      .locator(".settings-nav")
      .getByRole("button", { name: "通用设置", exact: true })
      .click();
    await expect
      .poll(() =>
        inspect(
          ({ webContents }) =>
            webContents
              .getAllWebContents()
              .filter((w) => w.getURL().includes("settings.html")).length,
        ),
      )
      .toBe(0);
  }
  await expect.poll(guests).toBe(12);
  await page
    .locator(".panel-tab")
    .last()
    .getByRole("button", { name: "关闭标签" })
    .click();
  await expect.poll(guests).toBe(11);
  await page.getByRole("button", { name: "新建面板", exact: true }).click();
  await page.getByRole("menuitem", { name: "浏览器", exact: true }).click();
  await expect.poll(guests).toBe(12);
  await expect(page.locator(".plugin-frontend-error")).toHaveCount(0);
  expect(surfaceErrors).toEqual([]);
  console.log(
    "PASS: twelve persistent panels coexist with settings; closing and reopening preserves other tabs.",
  );
} finally {
  await app?.close();
  server.close();
  await rm(data, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  });
}
