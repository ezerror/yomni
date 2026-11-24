import {
  pluginSurfaceStyles,
  pluginSurfaceIcons,
} from "@yomni/ui/plugin-surface";

/** Small working packages returned to the model before it starts authoring. */
export function pluginTemplate(
  kind: "frontend" | "node",
  id: string,
  title: string,
) {
  if (!/^[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+$/.test(id))
    throw new Error("Use a plugin ID such as local.focus-timer");
  const panelId = `${id}.panel`;
  const declaration = {
    title,
    permissions: [],
    requiresHost: { "yomni.ui.named-slots": 1 },
    frontends: { main: { root: "dist/ui", entry: "index.html" } },
    ...(kind === "frontend" ? { frontend: "main" } : {}),
    declarations: {
      consumes: {
        slots: [{
          id: panelId,
          target: { slot: "yomni.app-conversations.panels", version: 1 },
          content: { renderer: panelId },
        }],
      },
    },
  };
  return {
    "package.json": JSON.stringify(
      {
        name: id.replaceAll(".", "-"),
        version: "0.1.0",
        type: "module",
        ...(kind === "node" ? { exports: "./dist/index.js" } : {}),
        yomni: {
          id,
          apiVersion: 1,
          runtime: kind,
          manifest: "./yomni-manifest.json",
        },
        devDependencies: { "@yomni/plugin-sdk": "0.1.0" },
      },
      null,
      2,
    ),
    "yomni-manifest.json": JSON.stringify(declaration, null, 2),
    ...(kind === "node"
      ? {
          "src/index.ts": `export const activate = async () => ({
  renderers: [{ id: ${JSON.stringify(panelId)}, scope: "project",
    frontend: "main", launcher: { title: ${JSON.stringify(title)}, icon: "box" },
    requiredPermissions: [], render: async () => ({ title: ${JSON.stringify(title)}, children: [] }) }],
});`,
        }
      : {}),
    "ui/index.html": `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title.replace(/[&<>"']/g, "")}</title><link rel="stylesheet" href="./yomni-ui.css"><link rel="stylesheet" href="./style.css"></head><body><main class="yomni-plugin-surface"><header class="yomni-plugin-toolbar"><h1 class="yomni-plugin-title">${pluginSurfaceIcons.blocks}<span id="panel-title"></span></h1><button id="action" class="yomni-plugin-button" type="button">${pluginSurfaceIcons.play}<span></span></button></header><output id="result" class="yomni-plugin-output" aria-live="polite">0</output></main><script type="module" src="./main.js"></script></body></html>`,
    "ui/main.js": `import { yomni } from "@yomni/plugin-sdk";
let active = true;
async function localize() {
  const snapshot = await yomni.snapshot();
  if (!active) return;
  document.documentElement.lang = snapshot.locale;
  document.querySelector("#panel-title").textContent = ${JSON.stringify(title)};
  document.querySelector("#action span").textContent = snapshot.locale.startsWith("zh") ? "运行" : "Run";
}
let count = 0;
document.querySelector("#action").addEventListener("click", () => {
  document.querySelector("#result").textContent = String(++count);
});
const stop = yomni.onChanged(() => { void localize(); });
window.addEventListener("pagehide", () => { active = false; stop(); }, { once: true });
await localize();
await yomni.ready();`,
    "ui/yomni-ui.css": pluginSurfaceStyles,
    "ui/style.css": `.yomni-plugin-output { padding-block: 8px; }`,
  };
}
