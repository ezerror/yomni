import { afterEach, expect, test, vi } from "vitest";
import icon from "../assets/modera-icon.json";
const mocks = vi.hoisted(() => ({
  theme: {
    shouldUseDarkColors: false,
    shouldUseDarkColorsForSystemIntegratedUI: false,
  },
  create: vi.fn((data: string) => data),
}));
vi.mock("electron", () => ({
  nativeTheme: mocks.theme,
  nativeImage: { createFromDataURL: mocks.create },
}));
import { appIcon } from "../apps/desktop/src/main/window/app-icon";
afterEach(() => {
  mocks.theme.shouldUseDarkColors = false;
  mocks.theme.shouldUseDarkColorsForSystemIntegratedUI = false;
  vi.clearAllMocks();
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
