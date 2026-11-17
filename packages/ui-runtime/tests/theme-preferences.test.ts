import { afterEach, describe, expect, it, vi } from "vitest";
import {
  appearancePresets,
  resolveTypography,
  appearanceVariables,
} from "@yomni/ui";
import {
  readThemePreferences,
  themeAppearance,
  pluginThemeSnapshot,
  themeAccent,
} from "../src/theme";
import { codexThemePresets } from "../src/theme/codex-themes";

afterEach(() => vi.unstubAllGlobals());

describe("theme preference migration", () => {
  it("restores built-in welcome backgrounds and falls back to none for old or invalid choices", () => {
    for (const id of [
      "none",
      "clouds-and-swallows",
      "plum-night",
      "monochrome-ink",
    ]) {
      vi.stubGlobal("localStorage", {
        getItem: () => JSON.stringify({ welcomeBackgroundId: id }),
      });
      expect(readThemePreferences().welcomeBackgroundId).toBe(id);
    }
    for (const id of [
      undefined,
      "paper-hills",
      "paper-garden",
      "clouds-and-sailboat",
      "retired-background",
      {},
      42,
    ]) {
      vi.stubGlobal("localStorage", {
        getItem: () => JSON.stringify({ welcomeBackgroundId: id }),
      });
      expect(readThemePreferences().welcomeBackgroundId).toBe("none");
    }
  });
  it("defaults both modes to monochrome Yomni with the icon accent", () => {
    vi.stubGlobal("localStorage", { getItem: () => null });
    for (const mode of ["light", "dark"] as const) {
      const preferences = { ...readThemePreferences(), mode };
      expect(preferences.accent).toBe("#4141fd");
      expect(themeAccent(preferences)).toBe("#4141fd");
      expect(pluginThemeSnapshot(preferences).accent).toBe("#4141fd");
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
      ).toBe("yomni");
      expect(themeAppearance(preferences).palette).toBe("warm-ink");
      expect(themeAccent(preferences)).toBe("#c4492d");
      expect(pluginThemeSnapshot(preferences).colors).toMatchObject(
        mode === "light"
          ? { page: "#faf6ee", ink: "#35271f", muted: "#786450" }
          : { page: "#201c19", ink: "#f4e6d5", muted: "#bda58e" },
      );
    }
  });

  it("replaces old implicit default accents but preserves explicit overrides", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => JSON.stringify({ mode: "light", accent: "#3978F6" }),
    });
    expect(themeAccent(readThemePreferences())).toBe("#4141fd");
    vi.stubGlobal("localStorage", {
      getItem: () => JSON.stringify({ mode: "light", accent: "#ef6624" }),
    });
    expect(themeAccent(readThemePreferences())).toBe("#4141fd");
    vi.stubGlobal("localStorage", {
      getItem: () => JSON.stringify({ mode: "light", lightAccent: "#3978F6" }),
    });
    expect(themeAccent(readThemePreferences())).toBe("#3978F6");
    vi.stubGlobal("localStorage", {
      getItem: () => JSON.stringify({ mode: "light", lightAccent: "#ef6624" }),
    });
    expect(themeAccent(readThemePreferences())).toBe("#ef6624");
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
  it("migrates retired built-in presets to Yomni", () => {
    vi.stubGlobal("localStorage", {
      getItem: () =>
        JSON.stringify({
          mode: "system",
          accent: "#7c6cf2",
          appearance: appearancePresets.compact,
        }),
    });
    const preferences = readThemePreferences();
    expect(preferences.lightThemeId).toBe("yomni");
    expect(preferences.darkThemeId).toBe("yomni");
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
      expect(preferences.lightThemeId).toBe("yomni");
      expect(preferences.darkThemeId).toBe("yomni");
      expect(themeAccent(preferences)).toBe("#123456");
    }
  });

  it("preserves a legacy plugin choice for both modes", () => {
    vi.stubGlobal("localStorage", {
      getItem: () =>
        JSON.stringify({
          mode: "system",
          themePluginId: "yomni.starlight-theme",
        }),
    });
    const preferences = readThemePreferences();
    expect(preferences.lightThemeId).toBe("plugin:yomni.starlight-theme");
    expect(preferences.darkThemeId).toBe("plugin:yomni.starlight-theme");
  });
});

describe("Codex-inspired typography", () => {
  it("corrects the former Inter profile through persisted and per-mode settings", () => {
    const previous = {
      uiFont: "system",
      contentFont: "ui",
      codeFont: "system",
      uiSize: 14,
      contentSize: 14,
      codeSize: 13,
      lineHeight: 1.65,
    };
    vi.stubGlobal("localStorage", {
      getItem: () =>
        JSON.stringify({
          mode: "light",
          ...previous,
          lightAppearance: { ...appearancePresets.yomni, typography: previous },
        }),
    });
    const preferences = readThemePreferences();
    expect(preferences.lineHeight).toBe(1.625);
    const appearance = themeAppearance(preferences);
    expect(appearance.typography.lineHeight).toBe(1.625);
    const tokens = appearanceVariables(appearance) as Record<string, unknown>;
    expect(tokens["--yomni-font"]).toBe(
      '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    );
    expect(tokens["--yomni-content-font"]).toBe(tokens["--yomni-font"]);
    expect(tokens["--yomni-code-font"]).toContain('"Liberation Mono", monospace');
    expect(tokens["--yomni-font-ui-weight"]).toBe(430);
    expect(tokens["--yomni-content-weight"]).toBe(430);
    expect(tokens["--yomni-code-weight"]).toBe(430);
    expect(preferences.codeSize).toBe(12);
    expect(resolveTypography({ ...previous, lineHeight: 1.625 }).codeSize).toBe(
      12,
    );
    expect(tokens["--yomni-font-weight-normal"]).toBe(400);
    expect(
      resolveTypography({
        ...previous,
        uiFont: "yahei",
        contentSize: 18,
        codeFont: "consolas",
        codeSize: 16,
      }),
    ).toMatchObject({
      uiFont: "yahei",
      contentSize: 18,
      codeFont: "consolas",
      codeSize: 16,
      lineHeight: 1.65,
    });
  });
  it("upgrades the old default profile and keeps custom typography", () => {
    const legacy = {
      uiFont: "system",
      contentFont: "noto",
      codeFont: "system",
      uiSize: 14,
      contentSize: 15,
      codeSize: 12,
      lineHeight: 1.625,
    };
    expect(resolveTypography(legacy)).toMatchObject({
      contentFont: "ui",
      contentSize: 14,
      codeSize: 12,
      lineHeight: 1.625,
    });
    expect(resolveTypography({ ...legacy, contentSize: 18 })).toMatchObject({
      contentFont: "noto",
      contentSize: 18,
      codeSize: 12,
    });
  });
});
