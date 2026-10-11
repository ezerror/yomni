import Module, { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { delimiter, dirname } from "node:path";

/**
 * `_nodeModulePaths` is internal, but it is the only supported way to extend a
 * CommonJS module's resolution chain. Every plugin host that injects native
 * modules relies on it, and its behaviour has been stable since Node 4.
 */
const nodeModulePaths = (
  Module as unknown as { _nodeModulePaths(from: string): string[] }
)._nodeModulePaths;

interface LoadableCommonJsModule {
  filename: string;
  paths: string[];
  exports: unknown;
  load(filename: string): void;
  _compile(content: string, filename: string): void;
}

const LoadableModule = Module as unknown as new (
  id: string,
  parent: null,
) => LoadableCommonJsModule;

/**
 * Module resolution paths the host offers to plugins.
 *
 * A plugin installed outside the application tree cannot reach the host's
 * node_modules by walking up from its own directory, so native modules the
 * host provides (see tools/plugin-build/host-modules.json) would fail to
 * require. Appending these paths makes host-provided modules work from any
 * plugin location, which is what lets a first-party plugin be shaped exactly
 * like a third-party one.
 */
export function hostModulePaths(from?: string): string[] {
  // The main process is bundled to CommonJS, so __dirname is the built entry's
  // directory. Under a test runner or a build tool the module is ESM and this
  // falls back to the working directory, which resolves the same node_modules.
  const base =
    from ?? (typeof __dirname === "string" ? __dirname : process.cwd());
  return nodeModulePaths(base);
}

/**
 * Publishes the host's module directories so a worker thread a plugin starts
 * can reach them.
 *
 * `loadPluginModule` extends the resolution chain of the entry the host loads,
 * but a plugin that spawns a worker gets a fresh chain rooted at the worker
 * file. A plugin installed outside the application tree cannot walk up from
 * there to the host's node_modules, so a host-provided native module fails to
 * require even though the plugin's own entry loaded fine. Worker threads read
 * NODE_PATH while they initialise in ordinary Node. Electron workers also need
 * the SDK build's worker banner to append these paths explicitly to module.paths.
 *
 * NODE_PATH is consulted last, so a plugin that ships its own copy of a module
 * still wins and the host never shadows a plugin's own dependency. ESM
 * resolution ignores it, but plugins are bundled to CommonJS, so a bundled
 * worker is covered.
 */
export function exposeHostModulesToWorkers(paths: readonly string[]): void {
  const existing = (process.env.NODE_PATH ?? "")
    .split(delimiter)
    .filter(Boolean);
  process.env.NODE_PATH = [...new Set([...existing, ...paths])].join(delimiter);
}

/**
 * Loads a plugin's compiled CommonJS entry with the host's module paths
 * appended. Plugin code keeps using plain `require("better-sqlite3")`.
 *
 * `hostPaths` exists so tooling can reproduce the host's behaviour from a
 * different working directory; the host itself relies on the default.
 */
export function loadPluginModule(
  entry: string,
  hostPaths: string[] = hostModulePaths(),
  verifiedContent?: string,
): unknown {
  exposeHostModulesToWorkers(hostPaths);
  const require = createRequire(entry);
  delete require.cache[entry];
  const loaded = new LoadableModule(entry, null);
  loaded.filename = entry;
  loaded.paths = [...nodeModulePaths(dirname(entry)), ...hostPaths];
  // Module.load resets paths, discarding the host paths needed by packages
  // unpacked outside the application directory.
  loaded._compile(verifiedContent ?? readFileSync(entry, "utf8"), entry);
  return loaded.exports;
}
