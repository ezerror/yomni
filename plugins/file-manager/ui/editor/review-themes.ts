import { createThemeCollection } from "@pierre/theming";
import { normalizeTheme, type ThemeRegistration } from "shiki/core";

export function createTheme({
  load,
  ...metadata
}: {
  name: string;
  load(): Promise<ThemeRegistration | { default: ThemeRegistration }>;
  collection?: string;
  colorScheme?: "light" | "dark";
  displayName?: string;
}) {
  return {
    ...metadata,
    load: async () => {
      const theme = await load();
      return normalizeTheme("default" in theme ? theme.default : theme);
    },
  };
}

// The review UI exposes these two themes, not a catalog of every Shiki theme.
export const pierreThemes = createThemeCollection({
  themes: [
    {
      name: "pierre-light",
      colorScheme: "light",
      load: () => import("@pierre/theme/pierre-light"),
    },
    {
      name: "pierre-dark",
      colorScheme: "dark",
      load: () => import("@pierre/theme/pierre-dark"),
    },
  ],
});
export const shikiThemes = createThemeCollection({ themes: [] });
