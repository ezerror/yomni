import { pruneRuntime } from "./prune-runtime.mjs";
import { packager } from "@electron/packager";
import { rebuild } from "@electron/rebuild";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdir,
  readFile,
  writeFile,
  cp,
  readdir,
  rm,
  rename,
  access,
} from "node:fs/promises";
import { dirname, join, resolve, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "yaml";

import { pluginsRoot } from "../workspace-paths.mjs";
import { corePluginDirectories } from "./core-selection.mjs";
import { prepareBundledPackages } from "./bundled-packages.mjs";
import { writeBundledComposition } from "./bundled-composition.mjs";
const exec = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
if (process.platform !== "win32")
  throw new Error("This milestone validates Windows distribution only");
const run = join(root, "release", `modera-${Date.now()}`);
const staging = join(run, "staging");
const appDir = join(staging, "app");
const resources = join(staging, "resources");
await mkdir(appDir, { recursive: true });
await mkdir(join(resources, "plugins"), { recursive: true });
const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const electronVersion = JSON.parse(
  await readFile(join(root, "node_modules/electron/package.json"), "utf8"),
).version;
const dependencies = {};
for (const name of Object.keys(pkg.dependencies))
  // The renderer bundles this workspace package; it is not a host runtime dependency.
  // Resolving it from npm would fail because the UI package is local-only.
  if (
    [
      "node-pty",
      "better-sqlite3",
      "@vscode/ripgrep",
      "pdfjs-dist",
      "esbuild",
    ].includes(name)
  )
    dependencies[name] = JSON.parse(
      await readFile(join(root, "node_modules", name, "package.json"), "utf8"),
    ).version;
await writeFile(
  join(appDir, "package.json"),
  JSON.stringify(
    {
      name: "modera",
      productName: "Modera",
      version: pkg.version,
      private: true,
      type: "module",
      main: "out/main/index.js",
      dependencies,
    },
    null,
    2,
  ),
);
await cp(join(root, "out"), join(appDir, "out"), { recursive: true });
await cp(join(root, "core/config"), join(resources, "config"), {
  recursive: true,
});
await cp(join(root, "core/skills"), join(resources, "skills"), {
  recursive: true,
});
await cp(
  join(root, "core/market-source.json"),
  join(resources, "market-source.json"),
);
await cp(
  join(root, "core/packages/plugin-build/dist"),
  join(resources, "plugin-build"),
  { recursive: true },
);
const bundledLock =
  process.env.MODERA_BUNDLED_PLUGINS_LOCK ||
  (!process.env.MODERA_PLUGINS_DIR
    ? join(root, "core/config/bundled-plugins.lock.json")
    : undefined);
const packagedPluginsRoot = bundledLock
  ? await prepareBundledPackages(
      resolve(bundledLock),
      join(run, "locked-plugins"),
      {
        packageDirectory: process.env.MODERA_BUNDLED_PACKAGES_DIR,
        hostVersion: pkg.version,
      },
    )
  : pluginsRoot;
const shippedComposition = await writeBundledComposition(
  resolve(process.env.MODERA_CONFIG || process.env.MODERA_DEFAULT_CONFIG || join(root, "core/config/default.yml")),
  packagedPluginsRoot,
  join(resources, "config/default.yml"),
);
const core = await corePluginDirectories(
  shippedComposition,
  packagedPluginsRoot,
  ["modera.find-skills"],
);
const bundled = { core, optional: [] };
await writeFile(
  join(resources, "bundled-plugins.json"),
  JSON.stringify(bundled),
);
const composition = parse(
  await readFile(join(resources, "config/default.yml"), "utf8"),
);
const bundledIds = new Set(
  await Promise.all(
    bundled.core.map(
      async (id) =>
        JSON.parse(
          await readFile(join(packagedPluginsRoot, id, "plugin.json"), "utf8"),
        ).id,
    ),
  ),
);
bundledIds.add("modera.find-skills");
for (const profile of Object.values(composition.profiles))
  for (const id of Object.keys(profile.plugins ?? {}))
    if (!bundledIds.has(id)) delete profile.plugins[id];
await writeFile(join(resources, "config/default.yml"), stringify(composition));
for (const id of bundled.core) {
  const source = join(packagedPluginsRoot, id);
  const manifest = JSON.parse(
    await readFile(join(source, "plugin.json"), "utf8"),
  );
  const files = new Set([
    "plugin.json",
    manifest.main.split(/[\\/]/)[0],
    "package.json",
    "LICENSE",
    "NOTICE",
    ...Object.values(manifest.frontends ?? {}).map((frontend) => frontend.root),
  ]);
  for (const file of files) {
    if (
      [...files].some(
        (parent) => file !== parent && file.startsWith(parent + "/"),
      )
    )
      continue;
    await mkdir(join(resources, "plugins", id), { recursive: true });
    await cp(join(source, file), join(resources, "plugins", id, file), {
      recursive: true,
    }).catch((error) => {
      if (
        error.code !== "ENOENT" ||
        !["package.json", "LICENSE", "NOTICE"].includes(file)
      )
        throw error;
    });
  }
}
await cp(join(root, "LICENSE"), join(resources, "LICENSE"));
const hasNotices = await access(join(root, "third-party")).then(
  () => true,
  () => false,
);
if (hasNotices)
  await cp(join(root, "third-party"), join(resources, "third-party"), {
    recursive: true,
  });
const npm =
  process.env.npm_execpath ??
  join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
async function npmRun(args, label) {
  try {
    const result = await exec(process.execPath, [npm, ...args], {
      cwd: appDir,
      env: Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !/^npm_/i.test(key)),
      ),
      maxBuffer: 32 * 1024 * 1024,
    });
    await writeFile(join(run, `${label}.txt`), result.stdout + result.stderr);
  } catch (error) {
    await writeFile(
      join(run, `${label}.txt`),
      String(error.stdout ?? "") + String(error.stderr ?? error),
    );
    throw error;
  }
}
try {
  // Install into staging, never rebuild the developer's Node native modules.
  await npmRun(
    ["install", "--ignore-scripts", "--no-audit", "--no-fund"],
    "runtime-install",
  );
  await npmRun(["rebuild", "@vscode/ripgrep"], "ripgrep-install");
  const installedPackage = JSON.parse(
    await readFile(join(appDir, "package.json"), "utf8"),
  );
  if (installedPackage.dependencies?.[installedPackage.name])
    throw new Error(
      "Runtime installation introduced a self dependency; refusing recursive packaging",
    );
  // Node-API packages can already carry a compatible prebuild. Test under the
  // actual Electron runtime before attempting a compiler-toolchain rebuild.
  const probe = join(appDir, "native-probe.cjs");
  await writeFile(
    probe,
    `const Database = require("better-sqlite3");
const db = new Database(":memory:");
if (db.prepare("select 42 as value").get().value !== 42) throw new Error("SQLite probe failed");
db.close();
const rg = require("node:child_process").execFileSync(require("@vscode/ripgrep").rgPath, ["--version"], {encoding:"utf8"});
console.log(JSON.stringify({electron:process.versions.electron,node:process.versions.node,modules:process.versions.modules,napi:process.versions.napi,ripgrep:rg.split("\\n")[0]}));`,
  );
  const electronPath = join(root, "node_modules/electron/dist/electron.exe");
  const checkNative = () =>
    exec(electronPath, [probe], {
      cwd: appDir,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", NODE_PATH: "" },
      windowsHide: true,
    });
  let checked;
  try {
    checked = await checkNative();
  } catch (error) {
    await writeFile(
      join(run, "native-before-rebuild.txt"),
      String(error.stdout ?? "") + String(error.stderr ?? error),
    );
    await rebuild({
      buildPath: appDir,
      electronVersion,
      arch: process.arch,
      onlyModules: ["better-sqlite3"],
    });
    checked = await checkNative();
  }
  await writeFile(
    join(run, "native-probe.txt"),
    checked.stdout + checked.stderr,
  );
  await pruneRuntime(join(appDir, "node_modules"));
  const pruned = await checkNative();
  await writeFile(
    join(run, "native-after-prune.txt"),
    pruned.stdout + pruned.stderr,
  );
  await rm(probe);
  const abi = {
    version: 1,
    platform: process.platform,
    arch: process.arch,
    electronVersion,
    runtime: JSON.parse(checked.stdout.trim()),
    modules: Object.fromEntries(
      ["better-sqlite3", "@vscode/ripgrep"].map((name) => [
        name,
        dependencies[name],
      ]),
    ),
  };
  await writeFile(
    join(resources, "host-runtime.json"),
    JSON.stringify(abi, null, 2),
  );
  const paths = await packager({
    dir: appDir,
    name: "Modera",
    platform: "win32",
    arch: process.arch,
    electronVersion,
    out: join(run, "product"),
    asar: false,
    prune: false,
    ...(process.env.MODERA_ELECTRON_ZIP_DIR
      ? { electronZipDir: resolve(process.env.MODERA_ELECTRON_ZIP_DIR) }
      : {}),
    icon: join(root, "core/assets/modera.ico"),
    extraResource: [
      join(root, "core/assets/modera.ico"),
      join(resources, "LICENSE"),
      ...(hasNotices ? [join(resources, "third-party")] : []),
      join(resources, "plugins"),
      join(resources, "skills"),
      join(resources, "config"),
      join(resources, "bundled-plugins.json"),
      join(resources, "market-source.json"),
      join(resources, "plugin-build"),
      join(resources, "host-runtime.json"),
    ],
  });
  // Both app and plugin CJS/ESM/worker imports resolve through this common ancestor.
  for (const product of paths) {
    const source = resolve(product, "resources/app/node_modules");
    const destination = resolve(product, "resources/node_modules");
    for (const path of [source, destination]) {
      const inside = relative(resolve(run), path);
      if (inside.startsWith("..") || isAbsolute(inside))
        throw new Error("Unsafe runtime dependency move");
    }
    await rename(source, destination);
    const localeRoot = join(product, "locales");
    for (const file of await readdir(localeRoot))
      if (!["en-US.pak", "zh-CN.pak"].includes(file))
        await rm(join(localeRoot, file));
  }
  const result = {
    format: "portable-directory",
    signed: false,
    paths,
    electronVersion,
    staging: appDir,
    electronArchiveDirectory: process.env.MODERA_ELECTRON_ZIP_DIR ?? null,
  };
  await writeFile(join(run, "result.json"), JSON.stringify(result, null, 2));
  process.stdout.write(
    `Portable distribution: ${paths.join(", ")}\nEvidence: ${run}\n`,
  );
} catch (error) {
  await writeFile(join(run, "failure.txt"), String(error.stack ?? error));
  throw error;
}
