import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const env = {
  ...process.env,
  YOMNI_TEST_CLOSE_DIALOG: "1",
  YOMNI_TEST_DATA: await mkdtemp(join(tmpdir(), "yomni-close-")),
  ELECTRON_RENDERER_URL: "",
  YOMNI_PLUGINS_DIR: bundledPluginPath(""),
};
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
  args: [resolve("tests/desktop/bootstrap.mjs")],
  env,
});
try {
  const page = await app.firstWindow();
  await page.waitForSelector(".desktop-dialog-appearance");
  await page.evaluate(() => {
    const surface = document.createElement("div");
    surface.id = "test-overlay-surface";
    Object.assign(surface.style, {
      position: "fixed",
      inset: "0",
      zIndex: "2147483500",
      pointerEvents: "auto",
    });
    document.body.append(surface);
  });
  const requestClose = () =>
    app.evaluate(({ ipcMain, webContents }) => {
      const sender = webContents
        .getAllWebContents()
        .find((contents) => contents.getURL().includes("index.html"));
      ipcMain.emit("yomni-test:request-close", { sender });
    });
  await requestClose();
  const dialog = page.getByRole("dialog", { name: "退出 Yomni？" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveCSS("z-index", "211");
  await expect(dialog).toHaveCSS("outline-style", "none");
  const closeButton = dialog.getByRole("button", { name: "关闭" });
  await closeButton.focus();
  await expect(closeButton).toHaveCSS("outline-style", "none");
  await expect(closeButton).toHaveCSS("box-shadow", "none");
  await page.locator(".desktop-dialog-appearance").evaluate((node) => {
    node.setAttribute("data-theme", "dark");
  });
  await dialog.focus();
  await expect(dialog).toHaveCSS("outline-style", "none");
  await closeButton.click();
  await expect(dialog).toHaveCount(0);
  await requestClose();
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(dialog).toHaveCount(0);
  await requestClose();
  const exited = new Promise((resolve) => app.process().once("exit", resolve));
  await dialog.getByRole("button", { name: "退出", exact: true }).click();
  await exited;
  console.log("Close dialog layering, close, cancel and exit passed");
} finally {
  await app.close().catch(() => {});
}
