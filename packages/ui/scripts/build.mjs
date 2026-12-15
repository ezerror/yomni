import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import "./build-reference-css.mjs";
import "./verify-reference.mjs";
await import("./build-assistant-avatar-art.mjs");
await import("./build-component-loaders.mjs");
await copyFile(
  new URL("../vendor/liquid-glass/LICENSE", import.meta.url),
  new URL("../dist/liquid-glass/LICENSE", import.meta.url),
);
for (const file of [
  "workspace-motion.css",
  "agent-tool-group.css",
  "studio.css",
  "studio-controls.css",
  "settings-atlas.css",
  "yomni-brand.css",
  "identity-badge.css",
  "inbox.css",
  "sidebar-navigation.css",
  "activity-list.css",
  "icon-appearance.css",
  "assistant-avatar.css",
  "agent-identity.css",
  "settings-records.css",
  "accent-text.css",
  "link-preview.css",
  "image-viewer.css",
  "agent-context-usage.css",
  "file-reference.css",
  "menu.css",
  "capsule-toolbar.css",
  "panel-tab-strip.css",
  "scroll-area.css",
  "tasks.css",
  "extension-presentation.css",
  "extension-access-catalog.css",
  "management-workspace.css",
  "library-browser.css",
  "editor-controls.css",
  "indexing-status.css",
  "model-card.css",
  "model-controls.css",
  "model-picker.css",
  "model-provider-catalog.css",
  "shared-controls.css",
  "tab-controls.css",
  "overlay-controls.css",
  "tokens.css",
  "styles.css",
  "chat.css",
  "status-bar.css",
  "workspace-shell.css",
  "agent-results.css",
  "tool-presentation.css",
  "agent-research.css",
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
await mkdir("dist/fonts", { recursive: true });
// Remove obsolete assets produced by the former global Inter override.
await rm("dist/fonts/InterVariable.woff2", { force: true });
await rm("dist/fonts/Inter-LICENSE.txt", { force: true });
await copyFile(
  "src/reference/fonts/Geist-OFL.txt",
  "dist/fonts/Geist-LICENSE.txt",
);
// Shadow-root plugins cannot resolve KaTeX's relative font URLs. Bundle the
// woff2 faces into the shared stylesheet they embed.
const require = createRequire(import.meta.url);
await mkdir("dist/third-party/lucide", { recursive: true });
await copyFile(
  join(dirname(require.resolve("lucide-react/package.json")), "LICENSE"),
  "dist/third-party/lucide/LICENSE.txt",
);
const katexDirectory = dirname(require.resolve("katex/dist/katex.min.css"));
const katex = await readFile(join(katexDirectory, "katex.min.css"), "utf8");
const fontFiles = [
  ...new Set(
    [...katex.matchAll(/fonts\/([^)'" ]+\.woff2)/g)].map((match) => match[1]),
  ),
];
let embeddedKatex = katex;
for (const font of fontFiles) {
  const bytes = await readFile(join(katexDirectory, "fonts", font));
  embeddedKatex = embeddedKatex.replaceAll(
    `url(fonts/${font})`,
    `url(data:font/woff2;base64,${bytes.toString("base64")})`,
  );
}
// Data URLs are self-contained; drop the unsupported woff/ttf fallbacks.
embeddedKatex = embeddedKatex.replace(
  /,url\(fonts\/[^)]*\) format\("woff"\),url\(fonts\/[^)]*\) format\("truetype"\)/g,
  "",
);
await writeFile(
  "dist/markdown.css",
  `${embeddedKatex}\n${await readFile("src/markdown.css", "utf8")}`,
);
await mkdir("dist/third-party/pierre-trees", { recursive: true });
let treesDirectory = dirname(
  fileURLToPath(import.meta.resolve("@pierre/trees")),
);
while (true) {
  try {
    const manifest = JSON.parse(
      await readFile(join(treesDirectory, "package.json"), "utf8"),
    );
    if (manifest.name === "@pierre/trees") break;
  } catch {}
  const parent = dirname(treesDirectory);
  if (parent === treesDirectory)
    throw new Error("Cannot locate @pierre/trees license files");
  treesDirectory = parent;
}
await copyFile(
  join(treesDirectory, "LICENSE.md"),
  "dist/third-party/pierre-trees/LICENSE.txt",
);
await copyFile(
  join(treesDirectory, "NOTICE.md"),
  "dist/third-party/pierre-trees/NOTICE.txt",
);
// Remove the obsolete generated document from pre-migration builds.
await rm(new URL("../dist/guides.json", import.meta.url), { force: true });

// Remove files left by the retired model-control adapters from incremental builds.
for (const name of ["button", "toggle-group"])
  for (const extension of ["js", "js.map", "d.ts", "d.ts.map"])
    await rm(`dist/shadcn/${name}.${extension}`, { force: true });
await rm("dist/third-party/shadcn/LICENSE.txt", { force: true });
