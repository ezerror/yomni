import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import {
  packageApi,
  inventoryRuntime,
} from "../../../../tools/bundled-plugins.mjs";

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
export function selectBundledPlugins(lock, config) {
  const plugins = config?.profiles?.default?.plugins;
  if (lock?.format !== 2 || !Array.isArray(lock.plugins) || !plugins)
    throw new Error("Invalid bundled product inventory");
  const wanted = Object.keys(plugins).filter((id) => id !== "pal.find-skills");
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
) {
  const lock = JSON.parse(
    await readFile(join(packageRoot, "lock.json"), "utf8"),
  );
  const selected = selectBundledPlugins(lock, config);
  const { unpackBundledPlugins } = await packageApi();
  await unpackBundledPlugins(
    packageRoot,
    cache,
    hostVersion,
    selected.plugins.map((item) => item.id),
    inventoryRuntime(selected),
  );
  await mkdir(destination, { recursive: true });
  for (const item of selected.plugins)
    await cp(join(packageRoot, item.package), join(destination, item.package));
  await writeFile(
    join(destination, "lock.json"),
    JSON.stringify(selected, null, 2) + "\n",
  );
  return selected;
}

/** The same runtime decoder verifies portable products and extracted installer members. */
export async function verifyBundledProduct(product, cache, expected) {
  const resources = join(resolve(product), "resources");
  const app = JSON.parse(
    await readFile(join(resources, "app/package.json"), "utf8"),
  );
  const config = parse(
    await readFile(join(resources, "config/default.yml"), "utf8"),
  );
  const packages = join(resources, "plugin-packages");
  const lock = JSON.parse(await readFile(join(packages, "lock.json"), "utf8"));
  const selected = selectBundledPlugins(lock, config);
  assertBundledSubset(lock, selected);
  if (expected) assertBundledSubset(lock, expected);
  const { unpackBundledPlugins } = await packageApi();
  await unpackBundledPlugins(
    packages,
    cache,
    app.version,
    undefined,
    inventoryRuntime(lock),
  );
  const files = await readdir(packages);
  const allowed = new Set([
    "lock.json",
    ...lock.plugins.map((item) => item.package),
  ]);
  if (files.some((file) => !allowed.has(file)))
    throw new Error("Unexpected file in packaged plugin inventory");
  const runtime = JSON.parse(
    await readFile(join(resources, "host-runtime.json"), "utf8"),
  );
  const capabilities = runtime.capabilities;
  if (
    !capabilities ||
    !Object.keys(capabilities).length ||
    Object.entries(capabilities).some(
      ([key, value]) =>
        !key.startsWith("pal.") || !Number.isSafeInteger(value) || value < 1,
    )
  )
    throw new Error("Packaged host capabilities missing or invalid");
  return {
    version: app.version,
    platform: runtime.platform,
    arch: runtime.arch,
    lock,
    capabilities,
    bundledPlugins: lock.plugins
      .map(({ id, version }) => ({ id, version }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  };
}
