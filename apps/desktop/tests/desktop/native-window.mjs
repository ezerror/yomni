import { expect } from "@playwright/test";

/** Keep Electron acceptance on the real client area, including after a preview is handed off. */
export async function expectNativeWorkbenchViewport(application, page) {
  await expect
    .poll(
      async () => {
        const native = await application.evaluate(({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows().find((candidate) => {
            const url = candidate.webContents.getURL();
            return (
              url.startsWith("yomni-application:") &&
              new URL(url).pathname.endsWith("/index.html")
            );
          });
          if (!window) throw new Error("Native workbench window unavailable");
          return window.getContentSize();
        });
        const viewport = await page.evaluate(() => [innerWidth, innerHeight]);
        return viewport.every(
          (value, index) => Math.abs(value - native[index]) <= 1,
        );
      },
      { message: "Rendered viewport follows the native Electron client area" },
    )
    .toBe(true);
}

export async function resizeNativeWorkbench(application, page, width, height) {
  await application.evaluate(
    async ({ BrowserWindow }, { width, height }) => {
      const window = BrowserWindow.getAllWindows().find((candidate) => {
        const url = candidate.webContents.getURL();
        return (
          url.startsWith("yomni-application:") &&
          new URL(url).pathname.endsWith("/index.html")
        );
      });
      if (!window) throw new Error("Native workbench window unavailable");
      if (window.isMaximized()) {
        await new Promise((resolve) => {
          window.once("unmaximize", resolve);
          window.unmaximize();
        });
      }
      window.webContents.disableDeviceEmulation();
      window.setContentSize(width, height);
    },
    { width, height },
  );
  await expect
    .poll(async () => {
      const viewport = await page.evaluate(() => [innerWidth, innerHeight]);
      if (viewport[0] !== width || viewport[1] !== height) {
        // Windows may finish restoring its previous bounds after unmaximize fires.
        await application.evaluate(
          ({ BrowserWindow }, { width, height }) => {
            const window = BrowserWindow.getAllWindows().find(
              (candidate) =>
                candidate.webContents.getURL().startsWith("yomni-application:") &&
                new URL(candidate.webContents.getURL()).pathname.endsWith(
                  "/index.html",
                ),
            );
            window?.setContentSize(width, height);
          },
          { width, height },
        );
      }
      return page.evaluate(() => [innerWidth, innerHeight]);
    })
    .toEqual([width, height]);
  await expectNativeWorkbenchViewport(application, page);
}
