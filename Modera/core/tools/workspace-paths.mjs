import { resolve } from "node:path";
export const pluginsRoot = process.env.MODERA_PLUGINS_DIR
  ? resolve(process.env.MODERA_PLUGINS_DIR)
  : undefined;
export const examplesRoot = process.env.MODERA_EXAMPLES_DIR
  ? resolve(process.env.MODERA_EXAMPLES_DIR)
  : undefined;
export function pluginPath(...parts) {
  if (!pluginsRoot)
    throw new Error(
      "Set MODERA_PLUGINS_DIR to run plugin integration tools/tests",
    );
  return resolve(pluginsRoot, ...parts);
}
export function examplePath(...parts) {
  if (!examplesRoot)
    throw new Error("Set MODERA_EXAMPLES_DIR to run example integration tests");
  return resolve(examplesRoot, ...parts);
}
