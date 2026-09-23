import { pluginsRoot, pluginPath } from "../workspace-paths.mjs";
import { build } from "esbuild";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
pluginPath();
const root = resolve("core/tools/tool-gallery");
await mkdir(resolve(root, ".generated"), { recursive: true });
const outfile = resolve(root, ".generated/collect.cjs");
await build({
    alias: pluginsRoot ? { "@modera-fixtures": pluginsRoot } : {},
  entryPoints: [resolve(root, "collect.ts")],
  outfile,
  bundle: true,
  platform: "node",
  format: "cjs",
  packages: "external",
  logLevel: "warning",
});
const { collect } = await import(pathToFileURL(outfile).href);
const data = await collect();
await writeFile(
  resolve(root, ".generated/fixtures.json"),
  JSON.stringify(data),
);
const server = await createServer({
  configFile: false,
  root,
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 4318,
    strictPort: true,
    fs: { allow: [resolve(".")] },
  },
});
await server.listen();
console.log(
  `Tool gallery: http://127.0.0.1:4318 — ${data.definitions.length} tools, ${data.fixtures.length} scenarios. No tools are executed.`,
);
