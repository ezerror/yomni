import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";

/** Path declarations only: importing build tools must not unpack product artifacts. */
export const workspaceRoot = fileURLToPath(
  new URL("../../../", import.meta.url),
);
export const examplesRoot = process.env.MODERA_EXAMPLES_DIR
  ? resolve(process.env.MODERA_EXAMPLES_DIR)
  : join(workspaceRoot, "modera-plugin-starter/examples");
export const pluginSourcesRoot = process.env.MODERA_PLUGIN_SOURCES_DIR
  ? resolve(process.env.MODERA_PLUGIN_SOURCES_DIR)
  : resolve(workspaceRoot, "../plugins");
