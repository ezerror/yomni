import assert from "node:assert/strict";
import { resolve } from "node:path";
import { createServer, loadConfigFromFile } from "vite";
import { chromium } from "@playwright/test";

// Exercise Vite's real /@fs access checks, which production bundles bypass.
const loaded = await loadConfigFromFile(
  { command: "serve", mode: "development" },
  resolve("electron.vite.config.ts"),
);
const renderer = loaded.config.renderer;
if (process.env.PAL_TEST_LEGACY_UI_RESOLUTION === "1")
  renderer.resolve.alias = renderer.resolve.alias.filter(
    (entry) => String(entry.find) !== String(/^@anypal\/ui(?=\/|$)/),
  );
const server = await createServer({
  ...renderer,
  configFile: false,
  plugins: [...renderer.plugins, {
    name: "plugin-dev-probe",
    configureServer(server) {
      server.middlewares.use("/__plugin_probe", (_request, response) => {
        response.setHeader("Content-Type", "text/html");
        response.end("<!doctype html><div id='result'></div>");
      });
    },
  }],
  server: { ...renderer.server, host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  await server.listen();
  const base = server.resolvedUrls.local[0];
  const loader = await (await fetch(new URL("src/features/plugin-ui/trusted-renderer-module.ts", base))).text();
  const cssUrl = loader.match(/import\("([^"]+markdown\.css\?raw)"\)/)?.[1];
  assert.ok(cssUrl, "Vite must expose the shared Markdown CSS module");
  const response = await fetch(new URL(cssUrl, base));
  assert.match(response.headers.get("content-type"), /javascript/, "Shared CSS must be a JavaScript module, not Vite's fallback HTML");
  assert.match(await response.text(), /export default/);
  browser = await chromium.launch({ headless: true, ...(process.platform === "win32" ? { channel: "msedge" } : {}) });
  const page = await browser.newPage();
  // Use a separate blank document so the PAL application itself is never started.
  await page.goto(new URL("__plugin_probe", base).href);
  const result = await page.evaluate(async () => {
    const { loadTrustedComponent } = await import("/src/features/plugin-ui/trusted-renderer-module.ts");
    const outcomes = [];
    for (const plugin of ["file-manager", "git", "markdown-viewer"]) {
      const component = await loadTrustedComponent(`
        const css = globalThis.__palTrustedRenderer.uiMarkdownCss;
        export default function Panel() { return css.length; }
      `);
      outcomes.push([plugin, component()]);
    }
    if (globalThis.__palTrustedRenderer.uiMarkdown)
      throw new Error("A stylesheet-only consumer must not load the Markdown component module");
    return outcomes;
  });
  assert.equal(result.length, 3);
  assert.ok(result.every(([, length]) => length > 1000));
  console.log("Shared plugin styles load through the real Vite dev server for multiple consumers.");
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await server.close();
}
