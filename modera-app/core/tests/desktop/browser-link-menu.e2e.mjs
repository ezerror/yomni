import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { createTestRenderer } from "./dev-renderer.mjs";

const data = await mkdtemp(join(tmpdir(), "browser-link-menu-"));
const output = resolve("artifacts/desktop/browser-link-menu");
await mkdir(output, { recursive: true });
const record = {
  id: randomUUID(),
  projectId: "default",
  title: "Link and menu fixture",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  messages: [],
};
await mkdir(join(data, "sessions/conversations"), { recursive: true });
await mkdir(join(data, "project"));
await writeFile(
  join(data, "projects.json"),
  JSON.stringify({
    activeId: "default",
    items: [
      {
        id: "default",
        name: "Fixture",
        source: "local",
        path: join(data, "project"),
      },
    ],
  }),
);
await writeFile(
  join(data, "sessions/conversations", record.id + ".json"),
  JSON.stringify(record),
);
await writeFile(
  join(data, "sessions/index.json"),
  JSON.stringify([{ ...record, messages: undefined }]),
);
let app;
let logs = "";
const renderer = await createTestRenderer(data);
// Other workspace builds must not reload this isolated acceptance window.
await renderer?.watcher.close();
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      ELECTRON_RENDERER_URL: renderer?.resolvedUrls.local[0] ?? "",
    },
  });
  app.process().stdout.on("data", (chunk) => {
    logs += chunk;
  });
  app.process().stderr.on("data", (chunk) => {
    logs += chunk;
  });
  let page = await app.firstWindow();
  await page.waitForFunction(() => !!window.modera);
  if (
    await page.evaluate(
      async () => (await window.modera.userAccounts.session()).setupRequired,
    )
  ) {
    await page.evaluate(
      (password) =>
        window.modera.userAccounts.setup({
          username: "browser-fixture",
          displayName: "Browser fixture",
          password,
        }),
      randomUUID(),
    );
  }
  await expect
    .poll(
      async () => {
        for (const candidate of app.windows())
          if (
            await candidate
              .locator(".workspace")
              .count()
              .catch(() => 0)
          ) {
            page = candidate;
            return true;
          }
        return false;
      },
      { timeout: 25000 },
    )
    .toBe(true);
  page.setDefaultTimeout(15000);
  await page
    .locator(".conversation-row")
    .filter({ hasText: record.title })
    .first()
    .click();
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("Existing draft.");
  await page.evaluate(async () => {
    const ticket = await window.modera.plugins.prepareEnable(
      "modera.browser",
      null,
      true,
    );
    await window.modera.plugins.setEnabled(
      "modera.browser",
      null,
      true,
      ticket.value.token,
    );
  });

  await app.evaluate(({ ipcMain }) => {
    const original = ipcMain._invokeHandlers.get("plugins:host-panel-open");
    ipcMain.removeHandler("plugins:host-panel-open");
    ipcMain.handle("plugins:host-panel-open", async (...args) => {
      const panel = await original(...args);
      if (args[1]?.id === "modera.browser.preview")
        globalThis.browserPanel = panel;
      return panel;
    });
  });
  await page.getByRole("button", { name: "切换侧栏", exact: true }).click();
  await page.getByRole("button", { name: /^(浏览器|Browser)/ }).click();
  await expect(page.locator(".browser-panel")).toBeVisible();
  await expect
    .poll(() => app.evaluate(() => globalThis.browserPanel?.token))
    .toBeTruthy();
  const token = await app.evaluate(() => globalThis.browserPanel.token);
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    const handler = ipcMain._invokeHandlers.get("plugins:host-panel-call");
    ipcMain.removeHandler("plugins:host-panel-call");
    ipcMain.handle("plugins:host-panel-call", async (...args) => {
      try {
        return await handler(...args);
      } catch (e) {
        console.error(
          "CALL_FAILURE",
          JSON.stringify(args.slice(1)),
          JSON.stringify(
            BrowserWindow.fromWebContents(args[0].sender)?.getContentBounds(),
          ),
          args[0].sender.getZoomFactor(),
        );
        throw e;
      }
    });
  });

  await app.evaluate(({ session, net }) =>
    session
      .fromPartition("persist:plugin-web-modera.browser")
      .protocol.handle("https", (request) =>
        new URL(request.url).hostname !== "fixture.test"
          ? net.fetch(request, { bypassCustomProtocolHandlers: true })
          : new Response(
              '<!doctype html><body style="margin:0"><a id="test" style="display:block;height:100px;padding:10px" target="_blank" href="https://fixture.test/next">Open target link</a>',
              { headers: { "content-type": "text/html" } },
            ),
      ),
  );
  const command = (input) =>
    page.evaluate(
      ({ token, input }) =>
        window.modera.plugins.hostPanelCall(token, "web-command", input),
      { token, input },
    );
  await command({ type: "navigate", url: "https://fixture.test/root" });
  await expect
    .poll(() =>
      app.evaluate(({ webContents }) =>
        webContents
          .getAllWebContents()
          .some((w) => w.getURL() === "https://fixture.test/root"),
      ),
    )
    .toBe(true);
  if (process.env.BROWSER_TEST_ADGUARD === "1") {
    await command({
      type: "extension-install",
      source: "store",
      id: "bgnkhhnnamicmpeenaelnjfhikgbkllg",
    });
    await page.waitForTimeout(12000);
  }
  const rootState = await command({ type: "state" });
  const initial = rootState.tabs.find(
    (tab) => tab.url === "https://fixture.test/root",
  );
  await command({ type: "tab-select", id: initial.id });
  const checks = [];
  for (const zoom of [1, 0.9, 1.1]) {
    await app.evaluate(({ BrowserWindow }, zoom) => {
      const win = BrowserWindow.getAllWindows().find((w) =>
        w.webContents.getURL().includes("localhost"),
      );
      win.webContents.setZoomFactor(zoom);
      win.setContentSize(zoom === 1 ? 1400 : 1301, 901);
    }, zoom);
    for (const mode of ["click", "menu"]) {
      await command({ type: "tab-select", id: initial.id });
      const view = page.locator('webview[aria-hidden="false"]');
      await expect(view).toHaveCount(1);
      await expect(view).toBeVisible();
      await page.waitForTimeout(500);
      const box = await view.boundingBox();
      const point = { x: box.x + 50, y: box.y + 40 };
      const before = (await command({ type: "state" })).tabs.length;
      if (mode === "menu") {
        await page.mouse.click(point.x, point.y, { button: "right" });
        await expect
          .poll(async () => !!(await command({ type: "state" })).contextMenu)
          .toBe(true);
        const menu = (await command({ type: "state" })).contextMenu;
        assert(
          Math.abs(menu.x - point.x) < 3 && Math.abs(menu.y - point.y) < 3,
          JSON.stringify({ zoom, point, menu }),
        );
        await page.getByText("在新标签页打开链接", { exact: true }).click();
      } else await page.mouse.click(point.x, point.y);
      await expect
        .poll(async () => (await command({ type: "state" })).tabs.length)
        .toBe(before + 1);
      await expect
        .poll(async () => (await command({ type: "state" })).url)
        .toBe("https://fixture.test/next");
      await expect(view).toHaveCount(1);
      await expect
        .poll(() => view.evaluate((el) => el.getURL()))
        .toBe("https://fixture.test/next");
      await expect
        .poll(() =>
          view.evaluate((el) =>
            el.executeJavaScript("document.body.textContent"),
          ),
        )
        .toContain("Open target link");
      const targetBox = await view.boundingBox();
      assert(targetBox.width > 100 && targetBox.height > 100);
      checks.push({
        zoom,
        mode,
        url: await view.evaluate((el) => el.getURL()),
      });
      if (zoom === 1) {
        await page.waitForTimeout(200);
        await page.screenshot({ path: join(output, `${mode}.png`) });
      }
      await command({
        type: "tab-close",
        id: (await command({ type: "state" })).activeTab,
      });
    }
  }
  await page.evaluate(() =>
    localStorage.setItem("pal.browser.multiple-tabs", "false"),
  );
  await command({ type: "tabs-mode", multiple: false });
  await command({ type: "tab-select", id: initial.id });
  for (const mode of ["click", "menu"]) {
    await page.waitForTimeout(500);
    const singleView = page.locator('webview[aria-hidden="false"]').last();
    const singleBox = await singleView.boundingBox();
    const previousToken = await app.evaluate(
      () => globalThis.browserPanel.token,
    );
    if (mode === "menu") {
      await page.mouse.click(singleBox.x + 50, singleBox.y + 40, {
        button: "right",
      });
      await page.getByText("在新标签页打开链接", { exact: true }).click();
    } else await page.mouse.click(singleBox.x + 50, singleBox.y + 40);
    await expect
      .poll(() => app.evaluate(() => globalThis.browserPanel.token))
      .not.toBe(previousToken);
    await expect
      .poll(() => singleView.evaluate((el) => el.getURL()))
      .toBe("https://fixture.test/next");
    await expect
      .poll(() =>
        singleView.evaluate((el) =>
          el.executeJavaScript("document.body.textContent"),
        ),
      )
      .toContain("Open target link");
    await expect(page.locator(".browser-tabs")).toHaveCount(0);
    checks.push({
      multiple: false,
      mode,
      url: await singleView.evaluate((el) => el.getURL()),
    });
    await page.screenshot({ path: join(output, `single-${mode}.png`) });
  }
  assert(
    !logs.includes("Page viewport exceeds its host panel"),
    logs.slice(-10000),
  );
  await writeFile(join(output, "result.json"), JSON.stringify(checks, null, 2));
  console.log(JSON.stringify(checks));
} catch (error) {
  console.error(error);
  console.log(logs.slice(-8000));
  process.exitCode = 1;
} finally {
  await writeFile(join(output, "runtime.log"), logs);
  if (app) await app.close();
  await renderer?.close();
}
