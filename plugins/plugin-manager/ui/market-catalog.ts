import type { PluginManifest } from "@yomni/contracts";
import { coverArtwork } from "./market-cover-art";

const categories = new Map([
  ["web", ["Web", "网络"]],
  ["knowledge", ["Knowledge", "知识与记忆"]],
  ["development", ["Development", "开发"]],
  ["tasks", ["Tasks", "任务管理"]],
  ["productivity", ["Productivity", "效率"]],
  ["appearance", ["Appearance", "外观"]],
  ["files", ["Files", "文件"]],
  ["search", ["Search", "搜索"]],
  ["testing", ["Testing", "测试"]],
  ["interaction", ["Interaction", "用户交互"]],
  ["media", ["Media", "媒体"]],
  ["personalization", ["Personalization", "个性化"]],
]);

export function marketCategory(value: string | undefined, zh: boolean) {
  if (!value) return zh ? "扩展" : "Extensions";
  const labels = categories.get(value === "developer" ? "development" : value);
  return labels?.[zh ? 1 : 0] ?? value;
}

export const marketPageSize = 48;

export function marketColumns(width: number) {
  return width >= 944 ? 4 : width >= 690 ? 3 : width >= 430 ? 2 : 1;
}

/** Move a single row to the front before slicing pages. Never duplicate featured entries. */
export function marketOrder<T extends { manifest: PluginManifest }>(
  entries: readonly T[],
  columns: number,
) {
  if (!columns || entries.length <= columns)
    return { ordered: entries, featured: 0 };
  const picks = new Set<T>();
  const add = (item?: T) => {
    if (item && picks.size < columns) picks.add(item);
  };
  for (const entry of entries) {
    if (entry.manifest.banner) add(entry);
    if (picks.size === columns) break;
  }
  if (picks.size < columns) {
    const motifs = new Map<string, T>();
    for (const entry of entries) {
      const art = coverArtwork(entry.manifest);
      if (art && !motifs.has(art) && !picks.has(entry)) motifs.set(art, entry);
    }
    for (const motif of ["diagram", "landscape", "library", "companion"])
      add(motifs.get(motif));
    for (const entry of motifs.values()) add(entry);
  }
  for (const entry of entries) {
    if (picks.size === columns) break;
    add(entry);
  }
  return {
    ordered: [...picks, ...entries.filter((entry) => !picks.has(entry))],
    featured: picks.size,
  };
}
