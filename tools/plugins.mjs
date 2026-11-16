import { pluginSourceDirectory } from "../packages/plugin-build/src/plugin-source-directory.mjs";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const registry = JSON.parse(
  await readFile(
    join(root, "apps/desktop/config/official-plugins.json"),
    "utf8",
  ),
);
const [command = "build", ...selected] = process.argv.slice(2);
if (!["build", "pack", "test"].includes(command))
  throw new Error("Expected build, pack or test");
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Run through npm scripts");
for (const plugin of registry.plugins.filter(
  (item) => !selected.length || selected.includes(item.directory),
)) {
  const directory = pluginSourceDirectory(
    (process.env.YOMNI_PLUGIN_SOURCES_DIR ??
      process.env.YOMNI_PLUGIN_SOURCES_DIR) ||
      join(root, "plugins"),
    plugin.id,
  );
  console.log(`${plugin.id}: ${command}`);
  const result = spawnSync(
    process.execPath,
    [npm, "run", command, "--if-present"],
    {
      cwd: directory,
      stdio: "inherit",
      windowsHide: true,
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
