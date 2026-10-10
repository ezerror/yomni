import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareBundledPackages } from "../modera-app/core/tools/distribution/bundled-packages.mjs";
import { corePluginDirectories } from "../modera-app/core/tools/distribution/core-selection.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const lockPath = join(root, "modera-app/core/config/bundled-plugins.lock.json");
const lock = JSON.parse(await readFile(lockPath, "utf8"));
const cache = join(root, "artifacts/bundled-package-cache");
await mkdir(cache, { recursive: true });
for (const item of lock.plugins) {
  await cp(
    join(
      root,
      "artifacts/independent-repositories",
      item.repository.split("/").at(-1),
      "release/plugin-market",
      item.asset,
    ),
    join(cache, item.asset),
  );
}
const destination = join(
  root,
  "artifacts",
  `bundled-package-check-${Date.now()}`,
);
await prepareBundledPackages(lockPath, destination, {
  packageDirectory: cache,
  hostVersion: "0.1.0",
});
const selected = await corePluginDirectories(
  join(root, "modera-app/core/config/default.yml"),
  destination,
  ["modera.find-skills"],
);
if (selected.length !== lock.plugins.length)
  throw new Error("Bundled selection differs from lock");
const browser = {
  format: 1,
  plugins: lock.plugins.filter((item) => item.directory === "browser"),
};
const browserLock = join(cache, "browser.lock.json");
await writeFile(browserLock, JSON.stringify(browser));
const remote = destination + "-github";
await prepareBundledPackages(browserLock, remote, {
  gh: process.env.MODERA_GH_COMMAND,
  hostVersion: "0.1.0",
});
console.log(
  `Verified ${selected.length} locked built-in packages without source access; private GitHub download also passed.`,
);
