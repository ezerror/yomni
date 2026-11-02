import { buildSync } from "esbuild";
import { Module } from "node:module";
import { fileURLToPath } from "node:url";

// Node's component suites use the kernel lifecycle implementation. Compile only
// this test assembly in memory; never rebuild the plugin or shared devkit.
const filename = fileURLToPath(
  new URL("./plugin-context.cjs", import.meta.url),
);
const compiled = buildSync({
  stdin: {
    contents: `export { ResourceLifetime } from "../../../packages/plugin-host/src/resource-lifetime";
export { readPluginManifest } from "../../../packages/plugin-host/src/testing";`,
    resolveDir: fileURLToPath(new URL(".", import.meta.url)),
    sourcefile: "file-manager-test-context.ts",
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  write: false,
});
const loaded = new Module(filename);
loaded.filename = filename;
loaded._compile(compiled.outputFiles[0].text, filename);
const { ResourceLifetime, readPluginManifest } = loaded.exports;

/** Static public-context double for command/source-function tests, not admission evidence. */
export function pluginContext(options = {}) {
  const manifest = readPluginManifest(new URL("..", import.meta.url));
  const lifetime = new ResourceLifetime(options.signal);
  return {
    ...options,
    pluginId: manifest.id,
    storagePath: options.storagePath ?? "unused",
    signal: lifetime.signal,
    lifetime,
    grantedPermissions: new Set(manifest.permissions),
    withCallPolicy: (_policy, operation) => operation(),
    catalog: {
      list: () => [
        {
          manifest,
          generation: 1,
          enabled: true,
          available: true,
          demandable: false,
          state: "active",
          grantedPermissions: manifest.permissions,
        },
      ],
      changes: async function* () {},
    },
  };
}
