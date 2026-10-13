import { afterEach, describe, expect, it, vi } from "vitest";
import { appearancePresets } from "@modera/ui";
import {
  readThemePreferences,
  themeAppearance,
  pluginThemeSnapshot,
} from "../apps/desktop/src/renderer/src/app/theme";
import { codexThemePresets } from "../apps/desktop/src/renderer/src/app/codex-themes";

afterEach(() => vi.unstubAllGlobals());

describe("theme preference migration", () => {
  it("retains every extracted preset after reload and synchronizes plugin base colors", () => {
    expect(Object.keys(codexThemePresets)).toHaveLength(29);
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    for (const [id, preset] of Object.entries(codexThemePresets)) {
      for (const mode of ["light", "dark"] as const) {
        const seed = preset[mode];
        if (!seed) continue;
        expect(seed.surface).toMatch(/^#[a-f0-9]{6}$/i);
        expect(seed.ink).toMatch(/^#[a-f0-9]{6}$/i);
        expect(seed.accent).toMatch(/^#[a-f0-9]{6}$/i);
        vi.stubGlobal("localStorage", {
          getItem: () =>
            JSON.stringify({
              mode,
              lightThemeId: `codex:${id}`,
              darkThemeId: `codex:${id}`,
            }),
        });
        const preferences = readThemePreferences();
        expect(
          preferences[mode === "light" ? "lightThemeId" : "darkThemeId"],
        ).toBe(`codex:${id}`);
        expect(themeAppearance(preferences).colors.background).toBe(
          seed.surface,
        );
        const snapshot = pluginThemeSnapshot(preferences);
        expect(snapshot.colors.page).toBe(seed.surface);
        expect(snapshot.colors.ink).toBe(seed.ink);
        expect(snapshot.accent).toBe(seed.accent);
      }
    }
  });

  it("keeps custom colors and accents on an extracted theme", () => {
    vi.stubGlobal("localStorage", {
      getItem: () =>
        JSON.stringify({
          mode: "dark",
          darkThemeId: "codex:dracula",
          darkAccent: "#123456",
          darkAppearance: { colors: { background: "#234567" } },
        }),
    });
    const preferences = readThemePreferences();
    expect(themeAppearance(preferences).colors.background).toBe("#234567");
    expect(pluginThemeSnapshot(preferences).accent).toBe("#123456");
  });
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
