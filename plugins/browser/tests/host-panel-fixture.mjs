import { hostStyles } from "../../../tools/test-host-styles.mjs";
import { build } from "esbuild";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

/** Mount the shipped trusted host renderer with its current public props/API. */
export async function hostPanelFixture({ source = false } = {}) {
  const compiled = await build({
    plugins: [hostStyles],
    stdin: {
      contents: `import React from "react";
import { createRoot } from "react-dom/client";
import uiStylesCss from "@yomni/ui/host-styles.css";
import * as uiFull from "@yomni/ui";
globalThis.__yomniTrustedRenderer = { react: React, uiFull, uiStylesCss };
${source ? 'import BrowserPanel from "./ui/host.tsx";' : 'const { default: BrowserPanel } = (await import("/host.js")).createYomniFrontendModule();'}
const shadow = document.querySelector("#panel").attachShadow({mode:"open"});
const mount = document.createElement("div"), overlay = document.createElement("div");
mount.style.height = "100%";
shadow.append(mount, overlay);
const root = createRoot(mount);
const render = snapshot => root.render(React.createElement(BrowserPanel, {api: window.browserApi, snapshot, active: true, overlayRoot: overlay}));
window.renderBrowserSnapshot = render;
render(await window.browserApi.snapshot());`,
      resolveDir: fileURLToPath(new URL("..", import.meta.url)),
      sourcefile: "browser-panel-test.tsx",
    },
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "es2022",
    external: ["/host.js"],
    loader: { ".css": source ? "text" : "empty" },
    write: false,
  });
  const manifest = JSON.parse(
    await readFile(new URL("../yomni-manifest.json", import.meta.url), "utf8"),
  );
  const renderer = manifest.hostRenderers.browser;
  const module = await readFile(
    new URL(`../${renderer.root}/${renderer.entry}`, import.meta.url),
  );
  const server = createServer((request, response) => {
    if (request.url === "/") {
      response.setHeader("Content-Type", "text/html");
      response.end(
        '<!doctype html><meta charset="utf-8"><style>html,body,#panel{height:100%;margin:0}</style><div id="panel"></div><script type="module" src="/mount.js"></script>',
      );
    } else if (request.url === "/mount.js" || request.url === "/host.js") {
      response.setHeader("Content-Type", "text/javascript");
      response.end(
        request.url === "/mount.js" ? compiled.outputFiles[0].contents : module,
      );
    } else {
      response.writeHead(204);
      response.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}
