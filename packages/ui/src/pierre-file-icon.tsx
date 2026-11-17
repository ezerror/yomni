import {
  createFileTreeIconResolver,
  getBuiltInSpriteSheet,
} from "@pierre/trees";
import type { CSSProperties } from "react";
import {
  mediaIconSprite,
  pierreFileIcons,
  videoIconName,
} from "./pierre-media-icons.js";

const resolver = createFileTreeIconResolver(pierreFileIcons);
// Reuse the published sprites rather than maintaining another file association map.
const symbols = new Map(
  Array.from(
    (getBuiltInSpriteSheet("complete") + mediaIconSprite).matchAll(
      /<symbol\b[^>]*id="([^"]+)"[^>]*viewBox="([^"]+)"[^>]*>([\s\S]*?)<\/symbol>/g,
    ),
    ([, id, viewBox, content]) => [
      id!,
      { viewBox: viewBox!, content: content! },
    ],
  ),
);
const folderSymbol = {
  viewBox: "0 0 16 16",
  content:
    '<path fill="currentColor" class="bg" opacity=".35" d="M1.5 4A2.5 2.5 0 0 1 4 1.5h2.3c.5 0 1 .2 1.4.6l1.1 1.1H12A2.5 2.5 0 0 1 14.5 5.7v6.8A2.5 2.5 0 0 1 12 15H4a2.5 2.5 0 0 1-2.5-2.5z"/><path fill="currentColor" class="fg" d="M1.5 5.5h13v1h-13z"/>',
};
const groups: Record<string, string> = {};
for (const [color, tokens] of Object.entries({
  blue: "biome c cpp docker python typescript vscode",
  cyan: "go oxc react tailwind webpack",
  green: "bash markdown svgo vue",
  indigo: "bootstrap css eslint terraform",
  mauve: "bun",
  orange: "claude html json rust svg swift zig zip",
  pink: "graphql image sass",
  purple: "astro database vite video",
  red: "npm postcss ruby svelte yml",
  teal: "mcp prettier table",
  yellow: "babel browserslist folder javascript",
  gray: "default text",
}))
  for (const token of tokens.split(" ")) groups[token] = color;
const colors: Record<string, string> = {
  blue: "light-dark(#1a85d4,#69b1ff)",
  cyan: "light-dark(#1ca1c7,#68cdf2)",
  green: "light-dark(#199f43,#5ecc71)",
  indigo: "light-dark(#693acf,#9d6afb)",
  mauve: "light-dark(#594c5b,#79697b)",
  orange: "light-dark(#d47628,#ffa359)",
  pink: "light-dark(#d32a61,#ff678d)",
  purple: "light-dark(#a631be,#d568ea)",
  red: "light-dark(#d52c36,#ff6762)",
  teal: "light-dark(#17a5af,#64d1db)",
  yellow: "light-dark(#d5a910,#ffd452)",
  gray: "light-dark(#84848a,#adadb1)",
};

export function PierreFileIcon({
  path,
  kind = "file",
  color,
}: {
  path: string;
  kind?: "file" | "directory";
  open?: boolean;
  color?: string;
}) {
  const icon = resolver.resolveIcon("file-tree-icon-file", path);
  const symbol = kind === "directory" ? folderSymbol : symbols.get(icon.name);
  if (!symbol) return null;
  const token =
    kind === "directory"
      ? "folder"
      : (icon.token ?? (icon.name === videoIconName ? "video" : "default"));
  return (
    <svg
      className="yomni-file-type-icon"
      width="16"
      height="16"
      viewBox={symbol.viewBox}
      aria-hidden="true"
      focusable="false"
      style={
        {
          flex: "none",
          color:
            color ??
            `var(--trees-file-icon-color-${token}, ${colors[groups[token] ?? "gray"]})`,
        } as CSSProperties
      }
      dangerouslySetInnerHTML={{ __html: symbol.content }}
    />
  );
}
