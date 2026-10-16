import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";

const data = await mkdtemp(join(tmpdir(), "modera-system-icons-"));
const entry = join(data, "icons.cjs");
// The normal desktop test bootstrap intentionally disables the system tray.
await build({
  stdin: {
    contents: `
      import { app, BrowserWindow } from "electron";
      import { DesktopShell } from ${JSON.stringify(resolve("core/apps/desktop/src/main/window/desktop-shell.ts"))};
      app.setPath("userData", ${JSON.stringify(data)});
      app.whenReady().then(async () => {
        const window = new BrowserWindow({ show: false });
        const shell = new DesktopShell({ dataPath: ${JSON.stringify(data)}, window: () => window, tasks: async () => [] });
        await shell.initialize();
        shell.attach(window);
        await window.loadURL("about:blank");
      });
    `,
    resolveDir: process.cwd(),
  },
  outfile: entry,
  platform: "node",
  format: "cjs",
  bundle: true,
  external: ["electron"],
});
const env = {
  ...process.env,
};
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
  args: [entry],
  env,
});
try {
  const page = await app.firstWindow();
  await page.waitForLoadState();
  const result = await app.evaluate(({ nativeTheme, BrowserWindow, Tray }) => {
    const property =
      process.platform === "win32"
        ? "shouldUseDarkColorsForSystemIntegratedUI"
        : "shouldUseDarkColors";
    const descriptor = Object.getOwnPropertyDescriptor(nativeTheme, property);
    const setWindow = BrowserWindow.prototype.setIcon;
    const setTray = Tray.prototype.setImage;
    const captures = [];
    const sample = (image) => {
      const { width, height } = image.getSize();
      const bytes = image.toBitmap();
      const pixel = (x, y) => [
        ...bytes.subarray(
          (Math.floor(y * height) * width + Math.floor(x * width)) * 4,
          (Math.floor(y * height) * width + Math.floor(x * width)) * 4 + 4,
        ),
      ];
      return {
        symbol: pixel(256 / 512, 120 / 512),
        background: pixel(256 / 512, 32 / 512),
        corner: pixel(0, 0),
      };
    };
    BrowserWindow.prototype.setIcon = function (image) {
      captures.push({ kind: "window", ...sample(image) });
      return setWindow.call(this, image);
    };
    Tray.prototype.setImage = function (image) {
      captures.push({ kind: "tray", ...sample(image) });
      return setTray.call(this, image);
    };
    try {
      for (const dark of [false, true, false]) {
        Object.defineProperty(nativeTheme, property, {
          configurable: true,
          get: () => dark,
        });
        nativeTheme.emit("updated");
      }
      return captures;
    } finally {
      BrowserWindow.prototype.setIcon = setWindow;
      Tray.prototype.setImage = setTray;
      if (descriptor) Object.defineProperty(nativeTheme, property, descriptor);
      else delete nativeTheme[property];
      nativeTheme.emit("updated");
    }
  });
  for (const kind of ["tray", "window"]) {
    const frames = result.filter((frame) => frame.kind === kind);
    expect(frames).toHaveLength(3);
    const orange = [46, 84, 255, 255];
    const cream = [240, 249, 255, 255];
    frames.forEach((frame, index) => {
      const dark = index === 1;
      for (const [actual, expected] of [
        [frame.symbol, dark ? cream : orange],
        [frame.background, dark ? orange : cream],
      ]) {
        expected.forEach((value, channel) => {
          // Small tray images blend nearby colors during downsampling.
          expect(Math.abs(actual[channel] - value)).toBeLessThanOrEqual(8);
        });
      }
      expect(frame.corner[3]).toBe(0);
    });
  }
  console.log(
    "Real Electron tray/window icon updates passed with injected light/dark/light system-theme events.",
  );
} finally {
  await app.close();
}
