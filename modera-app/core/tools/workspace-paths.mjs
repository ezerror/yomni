import { pluginSourceDirectory } from "../packages/plugin-build/src/plugin-source-directory.mjs";
import { resolve, join } from "node:path";
import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
const workspace = fileURLToPath(new URL("../../../", import.meta.url));
export const pluginsRoot = process.env.MODERA_PLUGINS_DIR
  ? resolve(process.env.MODERA_PLUGINS_DIR)
  : await (
      await import("../../../tools/bundled-plugins.mjs")
    ).prepareBundledPlugins();
export const examplesRoot = process.env.MODERA_EXAMPLES_DIR
  ? resolve(process.env.MODERA_EXAMPLES_DIR)
  : join(workspace, "modera-plugin-starter/examples");
export const pluginSourcesRoot = process.env.MODERA_PLUGIN_SOURCES_DIR
  ? resolve(process.env.MODERA_PLUGIN_SOURCES_DIR)
  : resolve(workspace, "../plugins");
export function pluginSourcePath(name, ...parts) {
  return join(pluginSourceDirectory(pluginSourcesRoot, name), ...parts);
}
export function pluginSourceAliases() {
  return Object.fromEntries(
    readdirSync(pluginSourcesRoot, { withFileTypes: true })
      .filter(
        (entry) => entry.isDirectory() && /^(?:plugin|pal)-/.test(entry.name),
      )
      .map((entry) => [
        `@modera-fixtures/${entry.name.replace(/^(?:plugin|pal)-/, "")}`,
        join(pluginSourcesRoot, entry.name),
      ]),
  );
}
export function pluginPath(...parts) {
  if (!pluginsRoot)
    throw new Error(
      "Set MODERA_PLUGINS_DIR to run plugin integration tools/tests",
    );
  const target = resolve(pluginsRoot, ...parts);
  if (existsSync(target)) return target;
  const segments = parts.filter(Boolean).join("/").split(/[\\/]/);
  if (segments[0]) {
    const source = pluginSourceDirectory(pluginsRoot, segments[0]);
    if (existsSync(source)) return resolve(source, ...segments.slice(1));
  }
  return target;
}
export function examplePath(...parts) {
  if (!examplesRoot)
    throw new Error("Set MODERA_EXAMPLES_DIR to run example integration tests");
  return resolve(examplesRoot, ...parts);
}
