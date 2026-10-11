import { afterEach, describe, expect, it, vi } from "vitest";
import { appearancePresets } from "@modera/ui";
import { readThemePreferences } from "../apps/desktop/src/renderer/src/app/theme";

afterEach(() => vi.unstubAllGlobals());

describe("theme preference migration", () => {
  it("maps a legacy built-in preset to independent light and dark choices", () => {
    vi.stubGlobal("localStorage", {
      getItem: () =>
        JSON.stringify({
          mode: "system",
          accent: "#7c6cf2",
          appearance: appearancePresets.compact,
        }),
    });
    const preferences = readThemePreferences();
    expect(preferences.lightThemeId).toBe("compact");
    expect(preferences.darkThemeId).toBe("compact");
  });

  it("preserves a legacy plugin choice for both modes", () => {
    vi.stubGlobal("localStorage", {
      getItem: () =>
        JSON.stringify({
          mode: "system",
          themePluginId: "modera.starlight-theme",
        }),
    });
    const preferences = readThemePreferences();
    expect(preferences.lightThemeId).toBe("plugin:modera.starlight-theme");
    expect(preferences.darkThemeId).toBe("plugin:modera.starlight-theme");
  });
});
