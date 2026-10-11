import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, relative, isAbsolute } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { buildPlugin } from "../tools/plugin-build/build.mjs";
let root;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "modera-static-build-"));
  await mkdir(join(root, "src"));
  await writeFile(
    join(root, "plugin.json"),
    JSON.stringify({
      apiVersion: 1,
      id: "test.static",
      name: "Static",
      version: "0.1.0",
      main: "dist/index.cjs",
      permissions: [],
    }),
  );
});
afterEach(async () => {
  const inside = relative(resolve(tmpdir()), resolve(root));
  if (
    inside.startsWith("..") ||
    isAbsolute(inside) ||
    !inside.startsWith("modera-static-build-")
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
it("rejects a missing activate export without loading the module", async () => {
  await writeFile(join(root, "src/index.ts"), "export const other = 1;");
  await expect(buildPlugin(root)).rejects.toThrow("export activate");
});
it("rejects output traversal before writing outside dist", async () => {
  const manifest = JSON.parse(
    await readFile(join(root, "plugin.json"), "utf8"),
  );
  manifest.main = "dist/../escaped.cjs";
  await writeFile(join(root, "plugin.json"), JSON.stringify(manifest));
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
  await writeFile(join(root, "package.json"), '{"name":"test"}');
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
it("bundles worker dependencies instead of leaving them for the host", async () => {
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
  const manifest = JSON.parse(
    await readFile(join(root, "plugin.json"), "utf8"),
  );
  manifest.frontends = { main: { root: "dist/ui", entry: "index.html" } };
  await writeFile(join(root, "plugin.json"), JSON.stringify(manifest));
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
