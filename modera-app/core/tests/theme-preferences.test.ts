import { afterEach, describe, expect, it, vi } from "vitest";
import { appearancePresets } from "@modera/ui";
import {
  readThemePreferences,
  themeAppearance,
  pluginThemeSnapshot,
  themeAccent,
} from "../apps/desktop/src/renderer/src/app/theme";
import { codexThemePresets } from "../apps/desktop/src/renderer/src/app/codex-themes";

afterEach(() => vi.unstubAllGlobals());

describe("theme preference migration", () => {
  it("defaults both modes to monochrome Modera with the original accent", () => {
    vi.stubGlobal("localStorage", { getItem: () => null });
    for (const mode of ["light", "dark"] as const) {
      const preferences = { ...readThemePreferences(), mode };
      expect(preferences.accent).toBe("#ef6624");
      expect(themeAccent(preferences)).toBe("#ef6624");
      expect(pluginThemeSnapshot(preferences).accent).toBe("#ef6624");
      expect(pluginThemeSnapshot(preferences).colors).toMatchObject(
        mode === "light"
          ? { page: "#ffffff", ink: "#191b20", muted: "#777d87" }
          : { page: "#17191d", ink: "#ecedf0", muted: "#9297a0" },
      );
    }
  });

  it("persists Warm Ink independently in each mode and keeps plugin surfaces aligned", () => {
    for (const mode of ["light", "dark"] as const) {
      vi.stubGlobal("localStorage", {
        getItem: () =>
          JSON.stringify({
            mode,
            [mode === "light" ? "lightThemeId" : "darkThemeId"]: "warm-ink",
          }),
      });
      const preferences = readThemePreferences();
      expect(
        preferences[mode === "light" ? "lightThemeId" : "darkThemeId"],
      ).toBe("warm-ink");
      expect(
        preferences[mode === "light" ? "darkThemeId" : "lightThemeId"],
      ).toBe("modera");
      expect(themeAppearance(preferences).palette).toBe("warm-ink");
      expect(themeAccent(preferences)).toBe("#c4492d");
      expect(pluginThemeSnapshot(preferences).colors).toMatchObject(
        mode === "light"
          ? { page: "#faf6ee", ink: "#35271f", muted: "#786450" }
          : { page: "#201c19", ink: "#f4e6d5", muted: "#bda58e" },
      );
    }
  });

  it("replaces the old implicit blue default but preserves explicit overrides", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => JSON.stringify({ mode: "light", accent: "#3978F6" }),
    });
    expect(themeAccent(readThemePreferences())).toBe("#ef6624");
    vi.stubGlobal("localStorage", {
      getItem: () => JSON.stringify({ mode: "light", accent: "#ef6624" }),
    });
    expect(themeAccent(readThemePreferences())).toBe("#ef6624");
    vi.stubGlobal("localStorage", {
      getItem: () => JSON.stringify({ mode: "light", lightAccent: "#3978F6" }),
    });
    expect(themeAccent(readThemePreferences())).toBe("#3978F6");
    vi.stubGlobal("localStorage", {
      getItem: () => JSON.stringify({ mode: "light", accent: "#123456" }),
    });
    expect(themeAccent(readThemePreferences())).toBe("#123456");
  });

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
  it("migrates retired built-in presets to Modera", () => {
    vi.stubGlobal("localStorage", {
      getItem: () =>
        JSON.stringify({
          mode: "system",
          accent: "#7c6cf2",
          appearance: appearancePresets.compact,
        }),
    });
    const preferences = readThemePreferences();
    expect(preferences.lightThemeId).toBe("modera");
    expect(preferences.darkThemeId).toBe("modera");
  });

  it("replaces retired mode choices and retains explicit accent overrides", () => {
    for (const id of ["compact", "soft", "neutral", "codex"]) {
      vi.stubGlobal("localStorage", {
        getItem: () =>
          JSON.stringify({
            mode: "light",
            lightThemeId: id,
            darkThemeId: id,
            lightAccent: "#123456",
          }),
      });
      const preferences = readThemePreferences();
      expect(preferences.lightThemeId).toBe("modera");
      expect(preferences.darkThemeId).toBe("modera");
      expect(themeAccent(preferences)).toBe("#123456");
    }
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
