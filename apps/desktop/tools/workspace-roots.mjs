import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";

/** Path declarations only: importing build tools must not unpack product artifacts. */
export const workspaceRoot = fileURLToPath(
  new URL("../../..", import.meta.url),
);
export const examplesRoot = process.env.PAL_EXAMPLES_DIR
  ? resolve(process.env.PAL_EXAMPLES_DIR)
  : join(workspaceRoot, "packages/create-pal-plugin/examples");
export const pluginSourcesRoot = process.env.PAL_PLUGIN_SOURCES_DIR
  ? resolve(process.env.PAL_PLUGIN_SOURCES_DIR)
  : join(workspaceRoot, "plugins");
