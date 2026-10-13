import presets from "./codex-theme-presets.json";

export interface CodexThemeSeed {
  surface: string;
  ink: string;
  accent: string;
}
export const codexThemePresets: Record<
  string,
  {
    label: string;
    light?: CodexThemeSeed;
    dark?: CodexThemeSeed;
  }
> = presets;

export function codexThemeSeed(id: string, mode: "light" | "dark") {
  return id.startsWith("codex:")
    ? codexThemePresets[id.slice(6)]?.[mode]
    : undefined;
}

/** Derived Modera surfaces; the three base colors remain the extracted values. */
export function codexThemeColors(seed: CodexThemeSeed) {
  const mix = (weight: number) => {
    const channel = (offset: number) =>
      Math.round(
        parseInt(seed.surface.slice(offset, offset + 2), 16) * (1 - weight) +
          parseInt(seed.ink.slice(offset, offset + 2), 16) * weight,
      )
        .toString(16)
        .padStart(2, "0");
    return `#${channel(1)}${channel(3)}${channel(5)}`;
  };
  return {
    background: seed.surface,
    surface: mix(0.025),
    text: seed.ink,
    border: mix(0.15),
    soft: mix(0.06),
    muted: mix(0.6),
  };
}
