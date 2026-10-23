import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import "./build-reference-css.mjs";
import "./verify-reference.mjs";
for (const file of [
  "activity-list.css",
  "file-reference.css",
  "menu.css",
  "capsule-toolbar.css",
  "panel-tab-strip.css",
  "scroll-area.css",
  "tasks.css",
  "tokens.css",
  "styles.css",
  "chat.css",
  "agent-results.css",
  "tool-presentation.css",
  "tooltip.css",
  "notifications.css",
  "execution.css",
  "message-scroller.css",
  "command-menu.css",
  "agent-forms.css",
])
  await copyFile(`src/${file}`, `dist/${file}`);
await copyFile("src/collection.css", "dist/collection.css");
await copyFile("src/collection-workspace.css", "dist/collection-workspace.css");
await copyFile("src/settings-codex.css", "dist/settings-codex.css");
// Shadow-root plugins cannot resolve KaTeX's relative font URLs. Bundle the
// woff2 faces into the shared stylesheet they embed.
const katex = await readFile("node_modules/katex/dist/katex.min.css", "utf8");
const fontFiles = [...new Set([...katex.matchAll(/fonts\/([^)'" ]+\.woff2)/g)].map((match) => match[1]))];
let embeddedKatex = katex;
for (const font of fontFiles) {
  const bytes = await readFile(`node_modules/katex/dist/fonts/${font}`);
  embeddedKatex = embeddedKatex.replaceAll(`url(fonts/${font})`, `url(data:font/woff2;base64,${bytes.toString("base64")})`);
}
// Data URLs are self-contained; drop the unsupported woff/ttf fallbacks.
embeddedKatex = embeddedKatex.replace(/,url\(fonts\/[^)]*\) format\("woff"\),url\(fonts\/[^)]*\) format\("truetype"\)/g, "");
await writeFile("dist/markdown.css", `${embeddedKatex}\n${await readFile("src/markdown.css", "utf8")}`);
await mkdir("dist/third-party/pierre-trees", { recursive: true });
await copyFile(
  "node_modules/@pierre/trees/LICENSE.md",
  "dist/third-party/pierre-trees/LICENSE.txt",
);
await copyFile(
  "node_modules/@pierre/trees/NOTICE.md",
  "dist/third-party/pierre-trees/NOTICE.txt",
);
// Remove the obsolete generated document from pre-migration builds.
await rm(new URL("../dist/guides.json", import.meta.url), { force: true });
