import { mkdir, readFile, readdir, writeFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { materializePackage } from "./materialize-package.mjs";
import { verifyPackagedConsoleNode } from "./console-node.mjs";
import {
  openBundledPluginArchive,
  statIfPresent,
} from "./bundled-plugin-archive.mjs";
import {
  packageApi,
  bundledSkillCatalog,
  unpackBundledSnapshot,
} from "../../../../tools/bundled-plugins.mjs";

export { archiveBundledPlugins } from "./bundled-plugin-archive.mjs";

const require = createRequire(import.meta.url);
const { parse } = require("yaml");
const canonical = (value) =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => a.localeCompare(b)),
        )
      : item,
  );

/** Composition selects membership; the existing package lock owns identity and bytes. */
export function selectBundledPlugins(lock, config, skillIds = []) {
  const plugins = config?.profiles?.default?.plugins;
  if (lock?.format !== 2 || !Array.isArray(lock.plugins) || !plugins)
    throw new Error("Invalid bundled product inventory");
  const wanted = Object.keys(plugins).filter((id) => !skillIds.includes(id));
  const selected = wanted.map((id) => {
    const matches = lock.plugins.filter((item) => item.id === id);
    if (matches.length !== 1)
      throw new Error(`Default bundled plugin missing or duplicated: ${id}`);
    return matches[0];
  });
  return { format: 2, plugins: selected };
}

export function assertBundledSubset(actual, expected) {
  const byId = new Map(expected.plugins.map((item) => [item.id, item]));
  if (actual.plugins.length !== byId.size)
    throw new Error(
      "Packaged bundled inventory differs from the selected lock",
    );
  for (const item of actual.plugins) {
    const original = byId.get(item.id);
    if (!original || canonical(item) !== canonical(original))
      throw new Error(
        `Packaged bundled entry differs from source lock: ${item.id}`,
      );
  }
}

/** Verify before copying. The product lock is derived, never independently resolved. */
export async function stageBundledPlugins(
  packageRoot,
  config,
  destination,
  hostVersion,
  cache,
  skillsDirectory = resolve(packageRoot, "../skills"),
  matchesHostZod,
) {
  const { readBundledPluginLock } = await packageApi();
  const lock = await readBundledPluginLock(packageRoot);
  const selected = selectBundledPlugins(
    lock,
    config,
    (await bundledSkillCatalog(skillsDirectory)).map((skill) => skill.id),
  );
  const prepared = await unpackBundledSnapshot(
    packageRoot,
    cache,
    hostVersion,
    selected,
  );
  await mkdir(destination, { recursive: true });
  for (const item of selected.plugins)
    await materializePackage(
      join(prepared, item.directory),
      join(destination, item.directory),
      join(cache, "installations", item.generation),
      matchesHostZod,
    );
  await writeFile(
    join(destination, "lock.json"),
    JSON.stringify(selected, null, 2) + "\n",
  );
  return selected;
}

/** The same runtime decoder verifies portable products and extracted installer members. */
export async function verifyBundledProduct(product, expected) {
  const resources = join(resolve(product), "resources");
  const app = JSON.parse(
    await readFile(join(resources, "app/package.json"), "utf8"),
  );
  const config = parse(
    await readFile(join(resources, "config/default.yml"), "utf8"),
  );
  const packages = join(resources, "plugins");
  const {
    readBundledPluginLock,
    inspectPluginPackage,
    inspectPluginPackageFiles,
    parseBundledPluginLayout,
  } = await packageApi();
  const lock = await readBundledPluginLock(packages);
  const skills = await bundledSkillCatalog(join(resources, "skills"));
  for (const skill of skills)
    if (!(await stat(join(resources, "skills", skill.path))).isFile())
      throw new Error(`Bundled skill resource missing: ${skill.id}`);
  const selected = selectBundledPlugins(
    lock,
    config,
    skills.map((skill) => skill.id),
  );
  assertBundledSubset(lock, selected);
  if (expected) assertBundledSubset(lock, expected);
  const layoutFile = join(packages, "layout.json");
  const layout = await statIfPresent(layoutFile);
  if (layout && !layout.isFile())
    throw new Error("Invalid bundled plugin layout");
  const archived = layout
    ? parseBundledPluginLayout(
        JSON.parse(await readFile(layoutFile, "utf8")),
        lock.plugins.map((item) => item.directory),
      )
    : new Set();
  const archive = await openBundledPluginArchive(resources, archived);
  const files = await readdir(packages);
  const allowed = new Set([
    "lock.json",
    ...(layout ? ["layout.json"] : []),
    ...lock.plugins
      .filter((item) => !archived.has(item.directory))
      .map((item) => item.directory),
  ]);
  if (files.some((file) => !allowed.has(file)))
    throw new Error("Unexpected file in packaged plugin inventory");
  // Validate the delivered layout, without extracting archives or evaluating plugins.
  for (const { directory, ...item } of lock.plugins) {
    const inspected = archived.has(directory)
      ? await inspectPluginPackageFiles(
          (path) => archive.readJson(directory, path),
          (path) => archive.requireFile(directory, path),
        )
      : await inspectPluginPackage(join(packages, directory));
    const metadata = inspected.package;
    if (
      metadata.yomni?.id !== item.id ||
      metadata.name !== item.packageName ||
      metadata.version !== item.version
    )
      throw new Error(`Packaged plugin identity mismatch: ${item.id}`);
  }
  const runtime = JSON.parse(
    await readFile(join(resources, "host-runtime.json"), "utf8"),
  );
  await verifyPackagedConsoleNode(resources, runtime);
  const capabilities = runtime.capabilities;
  if (
    !capabilities ||
    !Object.keys(capabilities).length ||
    Object.entries(capabilities).some(
      ([key, value]) =>
        !key.startsWith("yomni.") || !Number.isSafeInteger(value) || value < 1,
    )
  )
    throw new Error("Packaged host capabilities missing or invalid");
  return {
    version: app.version,
    platform: runtime.platform,
    arch: runtime.arch,
    lock,
    skills,
    capabilities,
    bundledPlugins: lock.plugins
      .map(({ id, version }) => ({ id, version }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  };
}
