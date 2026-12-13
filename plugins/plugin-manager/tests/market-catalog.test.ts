import { expect, it } from "vitest";
import type { PluginManifest } from "@yomni/contracts";
import { marketOrder, marketPageSize } from "../ui/market-catalog";

function entry(number: number, fields: Partial<PluginManifest> = {}) {
  const manifest: PluginManifest = {
    id: "example.plugin-" + number,
    name: "Plugin " + number,
    version: "1.0.0",
    apiVersion: 1,
    main: "index.js",
    permissions: [],
    ...fields,
  };
  return { manifest };
}

it("keeps all entries once across pages when a later page contributes featured artwork", () => {
  const data = Array.from({ length: marketPageSize }, (_, i) => entry(i));
  const cover = entry(50, { banner: "data:image/png;base64,AAAA" });
  const diagram = entry(51, { icon: "workflow" });
  const entries = [...data, diagram, cover];
  const { ordered, featured } = marketOrder(entries, 4);
  expect(featured).toBe(4);
  expect(ordered.slice(0, 2)).toEqual([cover, diagram]);
  expect(ordered.slice(marketPageSize)).toEqual(data.slice(-2));
  expect(ordered.slice(2)).toEqual(data);
  expect(entries.at(-1)).toBe(cover);
});

it("keeps source order for a short catalog and a filtered result", () => {
  const entries = [entry(0), entry(1), entry(2, { icon: "workflow" })];
  for (const columns of [4, 0]) {
    expect(marketOrder(entries, columns)).toEqual({
      featured: 0,
      ordered: entries,
    });
  }
});
