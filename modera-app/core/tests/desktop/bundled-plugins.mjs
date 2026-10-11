import { join } from "node:path";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
const root = await prepareBundledPlugins();
export const bundledPluginPath = (...parts) => join(root, ...parts);
