import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer, loadConfigFromFile } from "vite";
import { chromium, expect } from "@playwright/test";

const artifacts = resolve(
  "artifacts/desktop",
  `trusted-renderer-concurrency-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
const concurrentModule = "/__trusted_concurrency.mjs";
const virtualModule = "\0pal-test:trusted-concurrency";
const sources = [
  `const React = globalThis.__yomniTrustedRenderer.react;
   const Button = globalThis.__yomniTrustedRenderer.uiFull.Button;
   export default function FirstPlugin() {
     const [count, setCount] = React.useState(0);
     return React.createElement("section", { "aria-label": "First plugin" },
       React.createElement("h2", null, "First plugin"),
       React.createElement(Button, { onClick: () => setCount(value => value + 1) }, "Count " + count));
   }`,
  `const React = globalThis.__yomniTrustedRenderer.react;
   const Select = globalThis.__yomniTrustedRenderer.uiFull.Select;
   export default function SecondPlugin() {
     const [value, setValue] = React.useState("alpha");
     return React.createElement("section", { "aria-label": "Second plugin" },
       React.createElement("h2", null, "Second plugin"),
       React.createElement(Select, { label: "Second plugin choice", value, onValueChange: setValue,
         options: [{ value: "alpha", label: "Alpha" }, { value: "beta", label: "Beta" }] }));
   }`,
];
const fixture = `
  import * as React from "react";
  import { createRoot } from "react-dom/client";
  import { UiProvider } from "@yomni/ui/provider";
  import "@yomni/ui/styles.css";
  import { loadTrustedComponent } from "/src/features/plugin-ui/trusted-renderer-module.ts";
  export async function mount() {
    const [FirstPlugin, SecondPlugin] = await Promise.all(${JSON.stringify(sources)}.map(source => loadTrustedComponent(source)));
    const root = createRoot(document.getElementById("result"));
    const render = theme => root.render(React.createElement(UiProvider, {
      theme, locale: "en", density: "compact", motion: "reduced",
      style: { minHeight: "100vh", padding: 24, background: "var(--yomni-page)" },
    }, React.createElement("main", { className: "probe-grid" }, React.createElement(FirstPlugin), React.createElement(SecondPlugin))));
    window.setProbeTheme = render;
    render("light");
    return Object.keys(globalThis.__yomniTrustedRenderer.uiFull).sort();
  }
`;

// Exercise Vite's real /@fs access checks, which production bundles bypass.
const loaded = await loadConfigFromFile(
  { command: "serve", mode: "development" },
  resolve("electron.vite.config.ts"),
);
const renderer = loaded.config.renderer;
if (
  (process.env.YOMNI_TEST_LEGACY_UI_RESOLUTION ??
    process.env.YOMNI_TEST_LEGACY_UI_RESOLUTION) === "1"
)
  renderer.resolve.alias = renderer.resolve.alias.filter(
    (entry) => String(entry.find) !== String(/^@yomni\/ui(?=\/|$)/),
  );
const server = await createServer({
  ...renderer,
  configFile: false,
  plugins: [
    ...renderer.plugins,
    {
      name: "plugin-dev-probe",
      resolveId(id) {
        if (id === concurrentModule) return virtualModule;
      },
      load(id) {
        if (id === virtualModule) return fixture;
      },
      configureServer(server) {
        server.middlewares.use(
          "/__plugin_probe",
          async (_request, response) => {
            response.setHeader("Content-Type", "text/html");
            response.end(
              await server.transformIndexHtml(
                "/__plugin_probe",
                `<!doctype html><style>
          body { margin: 0; }
          .probe-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
          .probe-grid section { padding: 16px; border: 1px solid var(--yomni-line); border-radius: 8px; }
          .probe-grid h2 { margin: 0 0 16px; font-size: 14px; }
          @media (max-width: 620px) { .probe-grid { grid-template-columns: 1fr; } }
        </style><div id='result'></div>`,
              ),
            );
          },
        );
      },
    },
  ],
  server: { ...renderer.server, host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  await server.listen();
  const base = server.resolvedUrls.local[0];
  const loader = await (
    await fetch(
      new URL("src/features/plugin-ui/trusted-renderer-module.ts", base),
    )
  ).text();
  const cssUrl = loader.match(/import\("([^"]+markdown\.css\?raw)"\)/)?.[1];
  assert.ok(cssUrl, "Vite must expose the shared Markdown CSS module");
  const response = await fetch(new URL(cssUrl, base));
  assert.match(
    response.headers.get("content-type"),
    /javascript/,
    "Shared CSS must be a JavaScript module, not Vite's fallback HTML",
  );
  assert.match(await response.text(), /export default/);
  browser = await chromium.launch({
    headless: true,
    ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // Use a separate blank document so the Yomni application itself is never started.
  await page.goto(new URL("__plugin_probe", base).href);
  const result = await page.evaluate(async () => {
    const { loadTrustedComponent } = await import(
      "/src/features/plugin-ui/trusted-renderer-module.ts"
    );
    const outcomes = [];
    for (const plugin of ["file-manager", "git", "markdown-viewer"]) {
      const component = await loadTrustedComponent(`
        const css = globalThis.__yomniTrustedRenderer.uiMarkdownCss;
        export default function Panel() { return css.length; }
      `);
      outcomes.push([plugin, component()]);
    }
    if (globalThis.__yomniTrustedRenderer.uiMarkdown)
      throw new Error(
        "A stylesheet-only consumer must not load the Markdown component module",
      );
    return outcomes;
  });
  assert.equal(result.length, 3);
  assert.ok(result.every(([, length]) => length > 1000));
  const exports = await page.evaluate(async (module) => {
    const { mount } = await import(module);
    return mount();
  }, concurrentModule);
  assert.deepEqual(exports, ["Button", "Select"]);
  const first = page.getByRole("region", { name: "First plugin", exact: true });
  const second = page.getByRole("region", {
    name: "Second plugin",
    exact: true,
  });
  await expect(first).toBeVisible();
  await expect(second).toBeVisible();
  await first.getByRole("button", { name: "Count 0", exact: true }).click();
  await expect(
    first.getByRole("button", { name: "Count 1", exact: true }),
  ).toBeVisible();
  const choice = second.getByRole("combobox", { name: "Second plugin choice" });
  await choice.click();
  await page.getByRole("option", { name: "Beta", exact: true }).click();
  await expect(choice).toHaveText("Beta");
  await first.getByRole("button", { name: "Count 1", exact: true }).click();
  await expect(
    first.getByRole("button", { name: "Count 2", exact: true }),
  ).toBeVisible();
  const screenshots = [];
  for (const [theme, width] of [
    ["light", 1000],
    ["dark", 480],
  ]) {
    await page.setViewportSize({ width, height: 600 });
    await page.evaluate((theme) => window.setProbeTheme(theme), theme);
    await expect(page.locator(".yomni-scope").first()).toHaveAttribute(
      "data-theme",
      theme,
    );
    await choice.click();
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(200);
    const path = join(artifacts, `${theme}-${width}.png`);
    await page.screenshot({ path, animations: "disabled" });
    screenshots.push(path);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(
      first.getByRole("button", { name: "Count 2", exact: true }),
    ).toBeVisible();
    await expect(choice).toHaveText("Beta");
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "No horizontal overflow",
    );
  }
  assert.deepEqual(errors, []);
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      { exports, screenshots, pageErrors: errors, styles: result },
      null,
      2,
    ),
  );
  console.log(
    "Shared plugin styles load through the real Vite dev server for multiple consumers.",
  );
  console.log(
    "Both concurrent plugin modules render and remain interactive:",
    artifacts,
  );
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await server.close();
}
