import {
  writePluginPackage,
  readPluginManifest,
  writePluginMetadata,
} from "./fixtures/plugin-package.ts";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, relative, isAbsolute } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as React from "react";
import { buildPlugin } from "../tools/plugin-build/build.mjs";
let root;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "yomni-static-build-"));
  await mkdir(join(root, "src"));
  await writePluginPackage(root, {
    apiVersion: 1,
    id: "test.static",
    name: "Static",
    version: "0.1.0",
    main: "dist/index.cjs",
    permissions: [],
  });
});
afterEach(async () => {
  const inside = relative(resolve(tmpdir()), resolve(root));
  if (
    inside.startsWith("..") ||
    isAbsolute(inside) ||
    !inside.startsWith("yomni-static-build-")
  )
    throw new Error("Invalid fixture cleanup");
  await rm(root, { recursive: true, force: true });
});
it("compiles without running plugin top-level code", async () => {
  await writeFile(
    join(root, "src/index.ts"),
    'throw new Error("PLUGIN_WAS_EXECUTED"); export const activate = () => ({});',
  );
  await expect(buildPlugin(root)).resolves.toHaveProperty("output");
});
async function writeHostFixtures() {
  // Minimal package exports: the compiler inspects names without executing plugin code.
  await mkdir(join(root, "node_modules/react"), { recursive: true });
  await writeFile(
    join(root, "node_modules/react/package.json"),
    '{"name":"react","type":"module","main":"index.js"}',
  );
  await writeFile(
    join(root, "node_modules/react/index.js"),
    "export default {};",
  );
  await mkdir(join(root, "node_modules/@yomni/ui"), { recursive: true });
  await writeFile(
    join(root, "node_modules/@yomni/ui/package.json"),
    '{"name":"@yomni/ui","type":"module","exports":{"./styles.css":"./styles.css","./host-styles.css":"./styles.css"}}',
  );
  for (const name of ["index.js", "markdown.js", "tool-execution.js"])
    await writeFile(
      join(root, "node_modules/@yomni/ui", name),
      "export const dummy = true;",
    );
  await writeFile(join(root, "node_modules/@yomni/ui/styles.css"), ".ui-fixture { color: red }");
  await mkdir(join(root, "ui"));
}

it.each([3, 4])("links only opt-in public CSS on host renderer v%i", async (version) => {
  const manifest = readPluginManifest(root);
  manifest.hostRenderers = { main: { root: "dist/ui", entry: "main.js" } };
  manifest.requiresHost = { "yomni.ui.workbench.hostRenderer": version };
  await writePluginPackage(root, manifest);
  await writePluginMetadata(root, { devDependencies: { "@yomni/ui": "0.1.0" } });
  await writeHostFixtures();
  await writeFile(join(root, "src/index.ts"), "export const activate = () => ({});");
  await writeFile(
    join(root, "ui/main.tsx"),
    'import css from "@yomni/ui/host-styles.css"; export default css;',
  );
  await buildPlugin(root);
  const module = await readFile(join(root, "dist/ui/main.js"), "utf8");
  const { createYomniFrontendModule } = await import(
    `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
  );
  if (version < 4) {
    expect(createYomniFrontendModule({}).default).toContain(".ui-fixture");
    expect(module).not.toContain("uiStylesCss");
    return;
  }
  expect(module.split("\n")[0]).toContain("__yomniTrustedRenderer.uiStylesCss");
  expect(module).not.toContain(".ui-fixture");
  const previous = globalThis.__yomniTrustedRenderer;
  try {
    globalThis.__yomniTrustedRenderer = { uiStylesCss: ".from-host {}" };
    expect(createYomniFrontendModule({}).default).toBe(".from-host {}");
  } finally {
    if (previous === undefined) delete globalThis.__yomniTrustedRenderer;
    else globalThis.__yomniTrustedRenderer = previous;
  }
});
it("bundles nested styles and imported SVG/PNG assets into an offline host renderer", async () => {
  const manifest = readPluginManifest(root);
  manifest.hostRenderers = { main: { root: "dist/ui", entry: "main.js" } };
  await writePluginPackage(root, manifest);
  await writeFile(
    join(root, "src/index.ts"),
    "export const activate = () => ({});",
  );
  await writeHostFixtures();
  await mkdir(join(root, "ui/assets"));
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M2 2h12v12H2z"/></svg>';
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j0C8AAAAASUVORK5CYII=",
    "base64",
  );
  await writeFile(join(root, "ui/assets/icon.svg"), svg);
  await writeFile(join(root, "ui/assets/icon.png"), png);
  await writeFile(
    join(root, "ui/main.tsx"),
    'import css from "./main.css"; import svg from "./assets/icon.svg"; import png from "./assets/icon.png"; export default { css, svg, png };',
  );
  await writeFile(
    join(root, "ui/main.css"),
    '@import "./nested.css"; .host {color:red}',
  );
  await writeFile(
    join(root, "ui/nested.css"),
    '@import "fixture-style/style.css"; @font-face{font-family:Fixture;src:url("./fixture.woff2")} .nested{display:grid}',
  );
  await mkdir(join(root, "node_modules/fixture-style"), { recursive: true });
  await writeFile(
    join(root, "node_modules/fixture-style/package.json"),
    JSON.stringify({
      name: "fixture-style",
      exports: { "./style.css": { style: "./main.css" } },
    }),
  );
  await writeFile(
    join(root, "node_modules/fixture-style/main.css"),
    ".conditional{color:blue}",
  );
  await writeFile(join(root, "ui/fixture.woff2"), "FONT_BYTES");
  await buildPlugin(root);
  const module = await readFile(join(root, "dist/ui/main.js"), "utf8");
  expect(module).toContain(".nested{display:grid}");
  expect(module).toContain(".conditional{color:#00f}");
  expect(module).toMatch(/data:font\/woff2[;,]/);
  expect(module).not.toContain("@import");
  expect(module).not.toContain("./fixture.woff2");
  expect(module).not.toContain(root);
  // Loading the emitted module directly has no asset-serving directory or HTTP
  // origin: imported image URLs must carry their complete original contents.
  const { createYomniFrontendModule } = await import(
    `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
  );
  const { default: renderer } = createYomniFrontendModule({});
  expect(renderer.svg).toMatch(/^data:image\/svg\+xml[;,]/);
  expect(renderer.png).toMatch(/^data:image\/png;base64,/);
  expect(await (await fetch(renderer.svg)).text()).toBe(svg);
  expect(Buffer.from(await (await fetch(renderer.png)).arrayBuffer())).toEqual(
    png,
  );
});
it("keeps each compiled UI module bound to its contributor during concurrent calls", async () => {
  const manifest = readPluginManifest(root);
  manifest.hostRenderers = { main: { root: "dist/ui", entry: "main.js" } };
  await writePluginPackage(root, manifest);
  await writePluginMetadata(root, {
    devDependencies: {
      "@yomni/plugin-sdk": "0.1.0",
      react: "19.1.1",
      "@yomni/ui": "0.1.0",
    },
  });
  for (const [name, files] of Object.entries({
    react: {
      "package.json": '{"type":"module","main":"index.js"}',
      "index.js": "export default {};",
    },
    "@yomni/ui": {
      "package.json":
        '{"type":"module","exports":{"./styles.css":"./styles.css"}}',
      "styles.css": "",
      "index.js": "export const dummy = true;",
      "markdown.js": "export const dummy = true;",
      "tool-execution.js": "export const dummy = true;",
    },
    "@yomni/plugin-sdk": {
      "package.json":
        '{"type":"module","exports":{".":"./index.js","./application":"./application.js","./application-clients":"./application-clients.js"}}',
      "index.js":
        "export const __bindPluginModule = implementation => implementation;",
      "application.js":
        'export function applicationPlatform(){throw new Error("GLOBAL_PLATFORM_USED")}',
      "application-clients.js": `export { applicationServices } from ${JSON.stringify(resolve("../../packages/plugin-sdk/dist/application-clients.js").replaceAll("\\", "/"))};`,
    },
  })) {
    const directory = join(root, "node_modules", name);
    await mkdir(directory, { recursive: true });
    for (const [name, body] of Object.entries(files))
      await writeFile(join(directory, name), body);
  }
  await writeFile(
    join(root, "src/index.ts"),
    "export const activate = () => ({});",
  );
  await mkdir(join(root, "ui"));
  await writeFile(
    join(root, "ui/main.tsx"),
    'import { applicationServices } from "@yomni/plugin-sdk/application-clients"; import { applicationPlatform } from "@yomni/plugin-sdk/application"; export function View(){return <section>view</section>} let count=0; export default async function run(wait){const n=++count; await wait; return [applicationPlatform().services.id,(await applicationServices().projects.list()).id,n];}',
  );
  await buildPlugin(root);
  const source = await readFile(join(root, "dist/ui/main.js"), "utf8");
  const { createYomniFrontendModule } = await import(
    `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
  );
  const previous = globalThis.__yomniTrustedRenderer;
  globalThis.__yomniTrustedRenderer = { ...previous, react: React };
  try {
    const view = createYomniFrontendModule({}).View();
    expect(view.type).toBe("section");
    expect(view.props.children).toBe("view");
    const first = createYomniFrontendModule({
      services: {
        id: "first",
        call: async () => ({ snapshot: { id: "first" } }),
      },
    }).default;
    const second = createYomniFrontendModule({
      services: {
        id: "second",
        call: async () => ({ snapshot: { id: "second" } }),
      },
    }).default;
    let release;
    const pending = first(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    expect(await second(Promise.resolve())).toEqual(["second", "second", 1]);
    release();
    expect(await pending).toEqual(["first", "first", 1]);
    expect(await first(Promise.resolve())).toEqual(["first", "first", 2]);
  } finally {
    globalThis.__yomniTrustedRenderer = previous;
  }
});
it("shares named APIs exposed through a CommonJS default object", async () => {
  const manifest = readPluginManifest(root);
  manifest.hostRenderers = { main: { root: "dist/ui", entry: "main.js" } };
  await writePluginPackage(root, manifest);
  await writePluginMetadata(root, { devDependencies: { i18next: "26.5.6" } });
  for (const [name, files] of Object.entries({
    react: {
      "package.json": '{"type":"module","main":"index.js"}',
      "index.js": "export default {};",
    },
    "@yomni/ui": {
      "package.json":
        '{"type":"module","exports":{"./styles.css":"./styles.css"}}',
      "styles.css": "",
      "index.js": "export const dummy = true;",
      "markdown.js": "export const dummy = true;",
      "tool-execution.js": "export const dummy = true;",
    },
    i18next: {
      "package.json": '{"main":"index.cjs"}',
      "index.cjs":
        'const api = { createInstance: () => "package instance", "not-an-identifier": true }; module.exports = api;',
    },
  })) {
    const directory = join(root, "node_modules", name);
    await mkdir(directory, { recursive: true });
    for (const [file, body] of Object.entries(files))
      await writeFile(join(directory, file), body);
  }
  await writeFile(
    join(root, "src/index.ts"),
    "export const activate = () => ({});",
  );
  await mkdir(join(root, "ui"));
  await writeFile(
    join(root, "ui/main.ts"),
    'import i18next, { createInstance } from "i18next"; export default { i18next, createInstance };',
  );
  await buildPlugin(root);
  const source = await readFile(join(root, "dist/ui/main.js"), "utf8");
  const { createYomniFrontendModule } = await import(
    `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
  );
  const previous = globalThis.__yomniTrustedRenderer;
  const instance = { origin: "shared host" };
  const shared = { createInstance: () => instance };
  globalThis.__yomniTrustedRenderer = { ...previous, i18next: shared };
  try {
    const renderer = createYomniFrontendModule({}).default;
    expect(renderer.i18next).toBe(shared);
    expect(renderer.createInstance).toBe(shared.createInstance);
    expect(renderer.createInstance()).toBe(instance);
  } finally {
    globalThis.__yomniTrustedRenderer = previous;
  }
});
it("runs the compiler CLI through an npm workspace package link", async () => {
  await writeFile(
    join(root, "src/index.ts"),
    "export const activate = () => ({});",
  );
  const result = await promisify(execFile)(
    process.execPath,
    [resolve("../../node_modules/@yomni/plugin-build/dist/build.mjs"), root],
    { windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } },
  );
  expect(result.stdout).toContain("built test.static@0.1.0");
  expect(await readFile(join(root, "dist/index.cjs"), "utf8")).toContain(
    "activate",
  );
});
it("rejects a missing activate export without loading the module", async () => {
  await writeFile(join(root, "src/index.ts"), "export const other = 1;");
  await expect(buildPlugin(root)).rejects.toThrow("export activate");
});
it("keeps explicit runtime dependency imports lazy in CommonJS output", async () => {
  await writePluginMetadata(root, { dependencies: { heavy: "1.0.0" } });
  await mkdir(join(root, "node_modules/heavy"), { recursive: true });
  await writeFile(
    join(root, "node_modules/heavy/package.json"),
    '{"name":"heavy","main":"index.cjs"}',
  );
  await writeFile(
    join(root, "node_modules/heavy/index.cjs"),
    'throw new Error("HEAVY_MODULE_LOADED");',
  );
  await writeFile(
    join(root, "src/index.ts"),
    'export const activate = async () => import("heavy");',
  );
  await buildPlugin(root);
  const plugin = createRequire(import.meta.url)(join(root, "dist/index.cjs"));
  await expect(plugin.activate()).rejects.toThrow("HEAVY_MODULE_LOADED");
});
it("rejects output traversal before writing outside dist", async () => {
  const manifest = readPluginManifest(root);
  manifest.main = "dist/../escaped.cjs";
  await writePluginPackage(root, manifest);
  await writeFile(
    join(root, "src/index.ts"),
    "export const activate = () => ({});",
  );
  await expect(buildPlugin(root)).rejects.toThrow();
  await expect(readFile(join(root, "escaped.cjs"))).rejects.toHaveProperty(
    "code",
    "ENOENT",
  );
});
it("rejects dependencies absent from package.json even if installed", async () => {
  await writeFile(
    join(root, "src/index.ts"),
    'import value from "hidden"; export const activate = () => value;',
  );
  await mkdir(join(root, "node_modules/hidden"), { recursive: true });
  await writeFile(
    join(root, "node_modules/hidden/index.js"),
    "module.exports = {};",
  );
  await expect(buildPlugin(root)).rejects.toThrow(
    'Undeclared dependency "hidden"',
  );
});
it("bundles worker development dependencies from its own checkout", async () => {
  await writePluginMetadata(root, {
    devDependencies: { "worker-dep": "1.0.0" },
  });
  await writeFile(
    join(root, "src/index.ts"),
    "export const activate = () => ({});",
  );
  await writeFile(
    join(root, "src/task.worker.ts"),
    'import value from "worker-dep"; console.log(value);',
  );
  await mkdir(join(root, "node_modules/worker-dep"), { recursive: true });
  await writeFile(
    join(root, "node_modules/worker-dep/package.json"),
    '{"type":"commonjs"}',
  );
  await writeFile(
    join(root, "node_modules/worker-dep/index.js"),
    'module.exports = "WORKER_BUNDLED_MARKER";',
  );
  await buildPlugin(root);
  const output = await readFile(join(root, "dist/task.worker.cjs"), "utf8");
  expect(output).toContain("WORKER_BUNDLED_MARKER");
  expect(output).not.toContain('require("worker-dep")');
});
it("emits frontend fonts beside bundled CSS for self-only surfaces", async () => {
  const manifest = readPluginManifest(root);
  manifest.frontends = { main: { root: "dist/ui", entry: "index.html" } };
  await writePluginPackage(root, manifest);
  await writeFile(
    join(root, "src/index.ts"),
    "export const activate = () => ({});",
  );
  await mkdir(join(root, "ui"));
  await writeFile(
    join(root, "ui/index.html"),
    '<link rel="stylesheet" href="main.css"><script src="main.js"></script>',
  );
  await writeFile(
    join(root, "ui/main.tsx"),
    'import "./fonts.css"; document.body.textContent = "ready";',
  );
  await writeFile(
    join(root, "ui/fonts.css"),
    '@font-face { font-family: Inter; src: url("./inter.ttf"); } @font-face { font-family: Geist; src: url("./geist.woff2"); }',
  );
  await writeFile(join(root, "ui/inter.ttf"), Buffer.from("TTF_FONT_BYTES"));
  await writeFile(
    join(root, "ui/geist.woff2"),
    Buffer.from("WOFF2_FONT_BYTES"),
  );
  await buildPlugin(root);
  const css = await readFile(join(root, "dist/ui/main.css"), "utf8");
  expect(css).not.toContain("data:");
  const assets = [
    ...css.matchAll(/url\((?:"|')?(?:\.\/)?(assets\/[^)"']+)(?:"|')?\)/g),
  ].map((match) => match[1]);
  expect(assets).toHaveLength(2);
  expect(
    await readFile(
      join(
        root,
        "dist/ui",
        assets.find((file) => file.endsWith(".ttf")),
      ),
      "utf8",
    ),
  ).toBe("TTF_FONT_BYTES");
  expect(
    await readFile(
      join(
        root,
        "dist/ui",
        assets.find((file) => file.endsWith(".woff2")),
      ),
      "utf8",
    ),
  ).toBe("WOFF2_FONT_BYTES");
});

it.each(["@yomni/ui", "@yomni/ui/primitives"])(
  "host renderers keep only used public UI exports and retain shared component identity (%s)",
  async (specifier) => {
    const manifest = readPluginManifest(root);
    manifest.hostRenderers = { main: { root: "dist/ui", entry: "main.js" } };
    await writePluginPackage(root, manifest);
    const metadata = JSON.parse(
      await readFile(join(root, "package.json"), "utf8"),
    );
    metadata.peerDependencies = { "@yomni/ui": "*" };
    await writeFile(join(root, "package.json"), JSON.stringify(metadata));
    await writeFile(
      join(root, "src/index.ts"),
      "export const activate = () => ({});",
    );
    await mkdir(join(root, "ui"));
    await writeFile(
      join(root, "ui/main.tsx"),
      `import { Button as Action } from ${JSON.stringify(specifier)}; export default Action;`,
    );
    const libs = join(root, "node_modules");
    await mkdir(join(libs, "react"), { recursive: true });
    await writeFile(
      join(libs, "react/package.json"),
      '{"name":"react","type":"module","main":"index.js"}',
    );
    await writeFile(join(libs, "react/index.js"), "export default {};");
    const ui = join(libs, "@yomni/ui");
    await mkdir(ui, { recursive: true });
    await writeFile(
      join(ui, "package.json"),
      '{"name":"@yomni/ui","type":"module","exports":{"./styles.css":"./styles.css","./primitives":{"import":"./primitives.js"}}}',
    );
    await writeFile(join(ui, "styles.css"), "");
    await writeFile(
      join(ui, "primitives.js"),
      'export { Button } from "./index.js";',
    );
    await writeFile(
      join(ui, "index.js"),
      "export const Button = () => {}; export const UnusedHeavyEditor = () => {};",
    );
    for (const file of ["tool-execution.js", "markdown.js"])
      await writeFile(join(ui, file), "export const dummy = true;");
    await buildPlugin(root);
    const source = await readFile(join(root, "dist/ui/main.js"), "utf8");
    expect(source.split("\n", 1)[0]).toContain("__yomniTrustedRenderer.uiFull.Button");
    expect(source.split("\n", 1)[0]).not.toContain("UnusedHeavyEditor");
    expect(source).not.toContain("UnusedHeavyEditor");
    const button = () => "same host component";
    const previous = globalThis.__yomniTrustedRenderer;
    globalThis.__yomniTrustedRenderer = { uiFull: { Button: button } };
    try {
      const module = await import(
        "data:text/javascript;base64," +
          Buffer.from(source).toString("base64") +
          "#" +
          encodeURIComponent(root)
      );
      expect(module.createYomniFrontendModule({}).default).toBe(button);
    } finally {
      globalThis.__yomniTrustedRenderer = previous;
    }
  },
);
