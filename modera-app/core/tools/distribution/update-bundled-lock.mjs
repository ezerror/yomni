import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const checkouts = resolve(
  process.argv[2] || join(root, "../artifacts/independent-repositories"),
);
const config = parse(
  await readFile(join(root, "core/config/default.yml"), "utf8"),
);
const plugins = [];
for (const id of Object.keys(config.profiles.default.plugins)) {
  if (id === "modera.find-skills") continue;
  const directory = id.replace(/^modera\./, "");
  const metadata = JSON.parse(
    await readFile(
      join(
        checkouts,
        `plugin-${directory}/release/plugin-market/plugin-release.json`,
      ),
      "utf8",
    ),
  );
  const entry = metadata.entries.find((item) => item.manifest.id === id);
  if (!entry) throw new Error(`Bundled plugin package missing: ${id}`);
  plugins.push({
    id,
    directory,
    version: entry.manifest.version,
    repository: `modera-ai/plugin-${directory}`,
    tag: `v${entry.manifest.version}`,
    asset: entry.url.split("/").at(-1),
    sha256: entry.sha256,
    bytes: entry.bytes,
    private: !process.argv.includes("--public"),
  });
}
await writeFile(
  join(root, "core/config/bundled-plugins.lock.json"),
  JSON.stringify({ format: 1, plugins }, null, 2) + "\n",
);
console.log(`Locked ${plugins.length} built-in plugin packages`);
