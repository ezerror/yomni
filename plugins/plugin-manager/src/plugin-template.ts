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
    extensions: ["yomni.ui.panel"],
    frontends: { main: { root: "dist/ui", entry: "index.html" } },
    ...(kind === "frontend" ? { frontend: "main" } : {}),
    declarations: {
      provides: { ui: [{ id: panelId, slot: "yomni.ui.panel" }] },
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
  ui: [{ id: ${JSON.stringify(panelId)}, slot: "yomni.ui.panel", scope: "project",
    frontend: "main", launcher: { title: ${JSON.stringify(title)}, icon: "box" },
    requiredPermissions: [], render: async () => ({ title: ${JSON.stringify(title)}, children: [] }) }],
});`,
        }
      : {}),
    "ui/index.html": `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title.replace(/[&<>"']/g, "")}</title><link rel="stylesheet" href="./style.css"></head><body><main><h1></h1><button id="action" type="button"></button><output id="result"></output></main><script type="module" src="./main.js"></script></body></html>`,
    "ui/main.js": `import { yomni } from "@yomni/plugin-sdk";
const zh = (await yomni.snapshot()).locale.startsWith("zh");
document.querySelector("h1").textContent = ${JSON.stringify(title)};
document.querySelector("#action").textContent = zh ? "运行" : "Run";
let count = 0;
document.querySelector("#action").addEventListener("click", () => {
  document.querySelector("#result").textContent = String(++count);
});
// The SDK is bound to this page. Use declared public commands for host operations.
void yomni.ready();`,
    "ui/style.css": `:root { color-scheme: light dark; font-family: var(--font-sans, system-ui); font-size: 13px; }
body { margin: 0; color: var(--text, CanvasText); background: var(--bg, Canvas); }
main { padding: 16px; display: grid; gap: 12px; justify-items: start; }
h1 { font-size: 16px; font-weight: 500; margin: 0; }
button { font: inherit; color: inherit; background: var(--surface-hover, ButtonFace); border: 1px solid var(--border, ButtonBorder); border-radius: 6px; padding: 4px 10px; cursor: pointer; }
button:focus { outline: none; }
output { font-variant-numeric: tabular-nums; }`,
  };
}
