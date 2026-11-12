import { afterEach, expect, test, vi } from "vitest";
import icon from "../assets/yomni-icon.json";
import branding from "../config/branding.json";
import { join } from "node:path";
const mocks = vi.hoisted(() => ({
  app: {
    isPackaged: false,
    getAppPath: vi.fn(() => "D:/dev/Yomni app"),
  },
  theme: {
    shouldUseDarkColors: false,
    shouldUseDarkColorsForSystemIntegratedUI: false,
  },
  create: vi.fn((data: string) => data),
}));
vi.mock("electron", () => ({
  app: mocks.app,
  nativeTheme: mocks.theme,
  nativeImage: { createFromDataURL: mocks.create },
}));
import { appIcon, configureAppTaskbarIcon } from "../src/main/window/app-icon";
afterEach(() => {
  vi.unstubAllGlobals();
  mocks.app.isPackaged = false;
  mocks.theme.shouldUseDarkColors = false;
  mocks.theme.shouldUseDarkColorsForSystemIntegratedUI = false;
  vi.clearAllMocks();
});

test.each([false, true])(
  "gives the Windows taskbar a persistent brand icon (packaged: %s)",
  (isPackaged) => {
    vi.stubGlobal("process", {
      ...process,
      platform: "win32",
      resourcesPath: "D:/installed/Yomni/resources",
    });
    mocks.app.isPackaged = isPackaged;
    const window = { setAppDetails: vi.fn() };

    configureAppTaskbarIcon(window);

    const details = window.setAppDetails.mock.calls[0]?.[0];
    expect(details?.appId).toBe(branding.appId);
    expect(details?.appIconPath).toBe(
      isPackaged
        ? join(process.resourcesPath, "yomni.ico")
        : join(mocks.app.getAppPath(), "assets", "yomni.ico"),
    );
    expect(details?.appIconIndex).toBe(0);
    expect(details).not.toHaveProperty("relaunchCommand");
  },
);

test("leaves taskbar identity to the platform outside Windows", () => {
  vi.stubGlobal("process", { ...process, platform: "darwin" });
  const window = { setAppDetails: vi.fn() };

  configureAppTaskbarIcon(window);

  expect(window.setAppDetails).not.toHaveBeenCalled();
});
test("chooses a readable icon for the Windows shell independently of the app theme", () => {
  expect(appIcon()).toBe(icon.data);
  mocks.theme.shouldUseDarkColors = true;
  expect(appIcon()).toBe(
    process.platform === "win32" ? icon.data : icon.darkData,
  );
  mocks.theme.shouldUseDarkColors = false;
  mocks.theme.shouldUseDarkColorsForSystemIntegratedUI = true;
  expect(appIcon()).toBe(
    process.platform === "win32" ? icon.darkData : icon.data,
  );
});
