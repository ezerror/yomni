import { pluginSourceDirectory } from "../../../packages/plugin-build/src/plugin-source-directory.mjs";
import { resolve, join } from "node:path";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { examplesRoot, pluginSourcesRoot } from "./workspace-roots.mjs";
export { examplesRoot, pluginSourcesRoot };
export const pluginsRoot =
  (process.env.YOMNI_PLUGINS_DIR ?? process.env.PAL_PLUGINS_DIR)
    ? resolve(process.env.YOMNI_PLUGINS_DIR ?? process.env.PAL_PLUGINS_DIR)
    : await (
        await import("../../../tools/bundled-plugins.mjs")
      ).prepareBundledPlugins();
export function pluginSourcePath(name, ...parts) {
  return join(pluginSourceDirectory(pluginSourcesRoot, name), ...parts);
}
export function pluginSourceAliases() {
  return Object.fromEntries(
    readdirSync(pluginSourcesRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) => {
        const directory = join(pluginSourcesRoot, entry.name);
        const file = join(directory, "package.json");
        if (!existsSync(file)) return [];
        const pkg = JSON.parse(readFileSync(file, "utf8"));
        return pkg.pal?.id
          ? [[`@yomni-fixtures/${pkg.pal.id.replace(/^pal\./, "")}`, directory]]
          : [];
      }),
  );
}
export function pluginPath(...parts) {
  if (!pluginsRoot)
    throw new Error(
      "Set YOMNI_PLUGINS_DIR to run plugin integration tools/tests",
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
    throw new Error("Set YOMNI_EXAMPLES_DIR to run example integration tests");
  return resolve(examplesRoot, ...parts);
}
