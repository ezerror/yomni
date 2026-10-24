import assert from "node:assert/strict";
import { resolveFileIcon } from "../dist/file-icon.js";
import { fileIconMap } from "../dist/file-icon-map.js";
import { fileIconAssets } from "../dist/file-icon-assets.js";

const cases = [
  ["photo.PNG", "image"], ["C:\\demo\\image.webp", "image"],
  ["README.md", "readme"], ["package.json", "nodejs"],
  ["Dockerfile", "docker"], [".gitignore", "git"],
  ["source.ts", "typescript"], ["view.tsx", "react_ts"],
  ["data.json", "json"], ["document.pdf", "pdf"],
  ["report.docx", "word"], ["table.xlsx", "table"],
  ["slides.pptx", "powerpoint"], ["video.mp4", "video"],
  ["song.mp3", "audio"], ["bundle.zip", "zip"],
  ["unrecognized.whatever", "file"], ["README", "readme"],
];
for (const [path, expected] of cases) assert.equal(resolveFileIcon(path), expected, path);
assert.notEqual(resolveFileIcon("types.d.ts"), resolveFileIcon("types.ts"), "compound extension precedence");
assert.notEqual(resolveFileIcon("src", "directory", true), resolveFileIcon("src", "directory"), "open folder");
assert.equal(resolveFileIcon("unknown", "directory"), "folder");
const symbols = new Set(Object.keys(fileIconAssets));
for (const source of [fileIconMap, fileIconMap.light]) for (const [key, value] of Object.entries(source)) {
  if (key === "light") continue;
  if (typeof value === "string") assert.ok(symbols.has(value), value);
  else if (value && typeof value === "object") for (const id of Object.values(value)) assert.ok(symbols.has(id), id);
}
for (const svg of Object.values(fileIconAssets)) {
  assert.match(svg, /^<svg\b/);
  assert.doesNotMatch(svg, /<script\b|\son\w+=|(?:href|src)="(?:https?:|javascript:)/i);
}
console.log(`PASS: file names, compound extensions, directories, fallback and ${symbols.size} bundled icon targets.`);
