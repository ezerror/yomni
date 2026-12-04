import { buildWindowsUpdateHelper } from "./build-update-helper.mjs";
import { pruneBundledPluginRuntime, pruneRuntime } from "./prune-runtime.mjs";
import { compactPiRuntime } from "./pi-runtime.mjs";
import { createPackageOutput } from "./package-output.mjs";
import { prepareWindowsConsoleNode } from "./console-node.mjs";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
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
import { productBrand } from "../../../../tools/product-brand.mjs";
import { sharedBundledZod } from "./materialize-package.mjs";

import { HOST_CAPABILITIES } from "../../../../packages/contracts/dist/index.js";
import { bundledSkillCatalog } from "../../../../tools/bundled-plugins.mjs";
import {
  archiveBundledPlugins,
  stageBundledPlugins,
  verifyBundledProduct,
} from "./bundled-product.mjs";
const exec = promisify(execFile);
const require = createRequire(import.meta.url);
function packageManifest(name) {
  const found = require.resolve
    .paths(name)
    ?.map((path) => join(path, name, "package.json"))
    .find((path) => existsSync(path));
  if (!found) throw new Error(`Installed package metadata missing: ${name}`);
  return found;
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
if (process.platform !== "win32")
  throw new Error("This milestone validates Windows distribution only");
const run = await createPackageOutput(join(root, "release"), "yomni");
const staging = join(run, "staging");
const appDir = join(staging, "app");
const resources = join(staging, "resources");
await mkdir(appDir, { recursive: true });
await mkdir(join(resources, "plugins"), { recursive: true });
const consoleNode = await prepareWindowsConsoleNode();
await buildWindowsUpdateHelper(join(resources, "update-helper"));
const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const electronVersion = JSON.parse(
  await readFile(require.resolve("electron/package.json"), "utf8"),
).version;
const dependencies = {};
// The renderer bundles this workspace package; it is not a host runtime dependency.
// Resolving it from npm would fail because the UI package is local-only.
for (const name of Object.keys(pkg.dependencies))
  if (name !== "@yomni/ui")
    dependencies[name] = JSON.parse(
      await readFile(packageManifest(name), "utf8"),
    ).version;
await writeFile(
  join(appDir, "package.json"),
  JSON.stringify(
    {
      name: "yomni",
      productName: productBrand.name,
      version: pkg.version,
      private: true,
      license: pkg.license,
      type: "module",
      main: "out/main/index.js",
      dependencies,
    },
    null,
    2,
  ),
);
// Electron Vite emits these two targets. Window frontends ship in their plugins.
for (const target of ["main", "preload"]) {
  await cp(join(root, "out", target), join(appDir, "out", target), {
    recursive: true,
  });
}
await cp(join(root, "config"), join(resources, "config"), {
  recursive: true,
});
await cp(join(root, "skills"), join(resources, "skills"), {
  recursive: true,
});
await cp(
  join(root, "market-source.json"),
  join(resources, "market-source.json"),
);
await cp(
  join(root, "../../packages/plugin-build/dist"),
  join(resources, "plugin-build"),
  { recursive: true },
);
if (process.env.YOMNI_CONFIG || process.env.YOMNI_DEFAULT_CONFIG)
  await cp(
    resolve(process.env.YOMNI_CONFIG || process.env.YOMNI_DEFAULT_CONFIG),
    join(resources, "config/default.yml"),
  );
const composition = parse(
  await readFile(join(resources, "config/default.yml"), "utf8"),
);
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
    const registry = process.env.YOMNI_NPM_REGISTRY;
    const result = await exec(
      process.execPath,
      [npm, ...args, ...(registry ? ["--registry", registry] : [])],
      {
        cwd: appDir,
        env: Object.fromEntries(
          Object.entries(process.env).filter(([key]) => !/^npm_/i.test(key)),
        ),
        maxBuffer: 32 * 1024 * 1024,
      },
    );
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
  // Staging installs skip lifecycle scripts; apply the same pinned runtime
  // patches used by development before packaging fresh npm dependencies.
  await mkdir(join(appDir, "patches"), { recursive: true });
  for (const file of await readdir(join(root, "patches"))) {
    const parts = file.split("+");
    const name = parts[0].startsWith("@")
      ? parts.slice(0, 2).join("/")
      : parts[0];
    if (!existsSync(join(appDir, "node_modules", name))) continue;
    await cp(join(root, "patches", file), join(appDir, "patches", file));
  }
  const patched = await exec(
    process.execPath,
    [
      require.resolve("patch-package/index.js"),
      "--patch-dir",
      "patches",
      "--error-on-fail",
    ],
    { cwd: appDir },
  );
  await writeFile(
    join(run, "runtime-patches.txt"),
    patched.stdout + patched.stderr,
  );
  const skillsDirectory = join(resources, "skills");
  const selected = await stageBundledPlugins(
    join(root, "plugin-packages"),
    composition,
    join(resources, "plugins"),
    pkg.version,
    join(root, "artifacts/bundled-plugins"),
    skillsDirectory,
    await sharedBundledZod(join(appDir, "node_modules")),
  );
  await pruneBundledPluginRuntime(
    join(resources, "plugins"),
    `${process.platform}-${process.arch}`,
  );
  await compactPiRuntime(join(resources, "plugins", "pi-agent"));
  const pluginArchive = await archiveBundledPlugins(resources, selected);
  const bundledIds = new Set([
    ...(await bundledSkillCatalog(skillsDirectory)).map((skill) => skill.id),
    ...selected.plugins.map((item) => item.id),
  ]);
  for (const profile of Object.values(composition.profiles))
    for (const id of Object.keys(profile.plugins ?? {}))
      if (!bundledIds.has(id)) delete profile.plugins[id];
  await writeFile(
    join(resources, "config/default.yml"),
    stringify(composition),
  );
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
const pnpm = require("pnpm").version;
if (pnpm !== "11.28.5") throw new Error("Installer pnpm version mismatch");
console.log(JSON.stringify({electron:process.versions.electron,node:process.versions.node,modules:process.versions.modules,napi:process.versions.napi,pnpm}));`,
  );
  const electronPath = require("electron");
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
    capabilities: HOST_CAPABILITIES,
    platform: process.platform,
    arch: process.arch,
    electronVersion,
    runtime: JSON.parse(checked.stdout.trim()),
    consoleNode: consoleNode.metadata,
    modules: Object.fromEntries(
      ["better-sqlite3", "node-pty", "pnpm"].map((name) => [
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
    name: productBrand.name,
    platform: "win32",
    arch: process.arch,
    electronVersion,
    out: join(run, "product"),
    tmpdir: false,
    asar: false,
    prune: false,
    ...(process.env.YOMNI_ELECTRON_ZIP_DIR
      ? {
          electronZipDir: resolve(
            process.env.YOMNI_ELECTRON_ZIP_DIR ??
              process.env.YOMNI_ELECTRON_ZIP_DIR,
          ),
        }
      : {}),
    icon: join(root, "assets/yomni.ico"),
    extraResource: [join(root, "assets/yomni.ico"), consoleNode.directory],
  });
  if (paths.length !== 1 || dirname(resolve(paths[0])) !== join(run, "product"))
    throw new Error("Unexpected packaged Windows output directory");
  // This staging tree belongs to this one product. Move it on the same volume
  // instead of asking Electron Packager to copy each dependency a second time.
  const shippedResources = join(paths[0], "resources");
  for (const name of [
    "plugins",
    ...(pluginArchive ? ["plugins.asar"] : []),
    "skills",
    "config",
    "market-source.json",
    "plugin-build",
    "host-runtime.json",
    "update-helper",
    ...(hasNotices ? ["third-party"] : []),
  ]) {
    await rename(join(resources, name), join(shippedResources, name));
  }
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
    await verifyBundledProduct(product, selected);
  }
  const result = {
    format: "portable-directory",
    signed: false,
    paths,
    bundledLock: selected,
    electronVersion,
    staging: appDir,
    electronArchiveDirectory:
      process.env.YOMNI_ELECTRON_ZIP_DIR ??
      process.env.YOMNI_ELECTRON_ZIP_DIR ??
      null,
  };
  await writeFile(join(run, "result.json"), JSON.stringify(result, null, 2));
  process.stdout.write(
    `Portable distribution: ${paths.join(", ")}\nEvidence: ${run}\n`,
  );
} catch (error) {
  await writeFile(join(run, "failure.txt"), String(error.stack ?? error));
  throw error;
}
