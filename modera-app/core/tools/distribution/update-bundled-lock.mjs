import { pluginSourceDirectory } from "../../packages/plugin-build/src/plugin-source-directory.mjs";
import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const exec = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const portableGh = resolve(root, "../../tools/gh.exe");
const gh =
  process.env.MODERA_GH_COMMAND || (existsSync(portableGh) ? portableGh : "gh");
const checkouts = resolve(
  process.argv.slice(2).find((value) => !value.startsWith("--")) ||
    process.env.MODERA_PLUGIN_REPOSITORIES_DIR ||
    join(root, "../../plugins"),
);
const config = parse(
  await readFile(join(root, "core/config/default.yml"), "utf8"),
);
const plugins = [];
const official = JSON.parse(
  await readFile(join(root, "core/config/official-plugins.json"), "utf8"),
);
for (const id of Object.keys(config.profiles.default.plugins)) {
  if (id === "modera.find-skills") continue;
  const metadata = JSON.parse(
    await readFile(
      join(
        pluginSourceDirectory(checkouts, id),
        "release/plugin-market/plugin-release.json",
      ),
      "utf8",
    ),
  );
  const entry = metadata.entries.find((item) => item.manifest.id === id);
  if (!entry) throw new Error(`Bundled plugin package missing: ${id}`);
  const repository = official.plugins.find(
    (item) => item.id === id,
  )?.repository;
  if (!repository || !/^[\w.-]+\/[\w.-]+$/.test(repository))
    throw new Error(`Official plugin repository missing or invalid: ${id}`);
  const tag = `v${entry.manifest.version}`;
  const asset = entry.url.split("/").at(-1);
  const published = JSON.parse(
    (
      await exec(gh, ["api", `repos/${repository}/releases/tags/${tag}`], {
        maxBuffer: 1024 * 1024,
        timeout: 120000,
        windowsHide: true,
      })
    ).stdout,
  );
  const remote = published.assets.find((item) => item.name === asset);
  if (
    published.draft ||
    published.prerelease ||
    !remote ||
    remote.size !== entry.bytes ||
    remote.digest !== `sha256:${entry.sha256}`
  )
    throw new Error(
      `Publish ${repository}@${tag} with this exact package before updating the bundled lock`,
    );
  const visibility = JSON.parse(
    (
      await exec(gh, ["api", `repos/${repository}`], {
        maxBuffer: 1024 * 1024,
        timeout: 120000,
        windowsHide: true,
      })
    ).stdout,
  );
  if (typeof visibility.private !== "boolean")
    throw new Error("Repository visibility unavailable: " + repository);
  if (process.argv.includes("--public") && visibility.private)
    throw new Error("Repository is still private: " + repository);
  plugins.push({
    id,
    directory,
    version: entry.manifest.version,
    repository,
    tag: `v${entry.manifest.version}`,
    asset: entry.url.split("/").at(-1),
    sha256: entry.sha256,
    bytes: entry.bytes,
    private: visibility.private,
  });
}
await writeFile(
  join(root, "core/config/bundled-plugins.lock.json"),
  JSON.stringify({ format: 1, plugins }, null, 2) + "\n",
);
console.log(`Locked ${plugins.length} built-in plugin packages`);
