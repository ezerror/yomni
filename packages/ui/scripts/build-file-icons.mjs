import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createRequire } from "node:module";

// Lockfile pins the upstream version; runtime never fetches icons from a CDN.
const root = dirname(createRequire(import.meta.url).resolve("material-icon-theme/package.json"));
const manifest = JSON.parse(await readFile(`${root}/dist/material-icons.json`, "utf8"));
const license = await readFile(`${root}/LICENSE`, "utf8");
const maps = ["fileExtensions", "fileNames", "folderNames", "folderNamesExpanded"];
const defaults = ["file", "folder", "folderExpanded"];
const select = source => Object.fromEntries([...maps, ...defaults].filter(key => source[key]).map(key => [key, source[key]]));
const data = { ...select(manifest), light: select(manifest.light ?? {}) };
const ids = new Set(defaults.map(key => manifest[key]));
for (const source of [data, data.light]) for (const key of maps) for (const id of Object.values(source[key] ?? {})) ids.add(id);
const markup = {};
for (const id of [...ids].sort()) {
  const file = resolve(root, "dist", manifest.iconDefinitions[id].iconPath);
  let svg = await readFile(file, "utf8");
  // Internal gradients/clips must stay unique in the shared sprite.
  svg = svg.replace(/\bid="([^"]+)"/g, (_, value) => `id="${id}--${value}"`)
    .replace(/url\(#([^)]+)\)/g, (_, value) => `url(#${id}--${value})`)
    .replace(/(href=")#([^"]+)/g, (_, prefix, value) => `${prefix}#${id}--${value}`);
  const match = svg.match(/<svg\b([^>]*)>([\s\S]*?)<\/svg>/);
  if (!match) throw new Error(`Invalid icon: ${id}`);
  const attrs = match[1].replace(/\s+xmlns(?:\:[\w-]+)?="[^"]*"/g, "");
  markup[id] = `<svg${attrs} width="100%" height="100%">${match[2]}</svg>`;
}
await writeFile("src/file-icon-assets.ts", `/*! Material Icon Theme (MIT)\n${license.replace(/\*\//g, "* /")} */\nexport const fileIconAssets: Record<string, string> = ${JSON.stringify(markup)};\n`);
await writeFile("src/file-icon-map.ts", `// Generated from material-icon-theme; regenerate with npm run icons:build.\nexport type IconAssociations = { file?: string; folder?: string; folderExpanded?: string; fileExtensions?: Record<string, string>; fileNames?: Record<string, string>; folderNames?: Record<string, string>; folderNamesExpanded?: Record<string, string> };\nexport const fileIconMap: IconAssociations & { light: IconAssociations } = ${JSON.stringify(data)};\n`);
console.log(`File icons: ${ids.size} local symbols, ${Object.keys(data.fileExtensions).length} extensions, ${Object.keys(data.fileNames).length} filenames.`);
