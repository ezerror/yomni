import { readFile, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { readBundledPluginLock } from "./bundled-plugin-packages";
import { inspectPluginPackage } from "./packages/inspect-package";
import {
  minimumHostVersion,
  type ValidatedPluginPackage,
} from "@yomni/contracts";

const layoutSchema = z
  .object({ format: z.literal(1), archived: z.array(z.string()) })
  .strict();

export interface ShippedPluginLocation {
  readonly directory: string;
  readonly archive: boolean;
  readonly inspected: ValidatedPluginPackage;
}

export function parseBundledPluginLayout(
  value: unknown,
  lockDirectories: readonly string[],
): ReadonlySet<string> {
  const layout = layoutSchema.parse(value);
  const archived = new Set(layout.archived);
  const locked = new Set(lockDirectories);
  if (archived.size !== layout.archived.length)
    throw new Error("Duplicate archived bundled plugin directory");
  for (const directory of archived)
    if (!locked.has(directory))
      throw new Error(
        `Archived plugin directory is not in the lock: ${directory}`,
      );
  return archived;
}

/** Shipped packages are prepared at build time; startup checks declarations/runtime only. */
export async function productPluginRoot(
  directory: string,
  hostVersion: string,
): Promise<ReadonlyMap<string, ShippedPluginLocation>> {
  const root = await realpath(directory);
  const lock = await readBundledPluginLock(root);
  const layout = await readFile(join(root, "layout.json"), "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    },
  );
  const archived =
    layout === undefined
      ? new Set<string>()
      : parseBundledPluginLayout(
          JSON.parse(layout),
          lock.plugins.map((item) => item.directory),
        );
  const archiveRoot = join(dirname(root), "plugins.asar");
  const locations = new Map<string, ShippedPluginLocation>();
  const entries = [...lock.plugins].sort((a, b) =>
    a.directory.localeCompare(b.directory),
  );
  async function inspect(
    item: (typeof entries)[number],
  ): Promise<ShippedPluginLocation> {
    if (
      item.platform !== process.platform ||
      item.arch !== process.arch ||
      item.modules !== process.versions.modules
    )
      throw new Error(`Bundled plugin runtime mismatch: ${item.id}`);
    const archive = archived.has(item.directory);
    const packageRoot = join(archive ? archiveRoot : root, item.directory);
    if ((await realpath(packageRoot)) !== packageRoot)
      throw new Error(`Bundled plugin path mismatch: ${item.id}`);
    const inspected = await inspectPluginPackage(packageRoot, { archive });
    const minimum = minimumHostVersion(inspected.manifest.requiresHost ?? {})
      .split(".")
      .map(Number);
    const difference =
      hostVersion
        .split(".")
        .map((value, index) => Number(value) - (minimum[index] ?? 0))
        .find((value) => value !== 0) ?? 0;
    if (difference < 0)
      throw new Error(`Incompatible bundled plugin: ${item.id}`);
    if (
      inspected.manifest.id !== item.id ||
      inspected.package.version !== item.version ||
      inspected.package.name !== item.packageName
    )
      throw new Error(`Bundled plugin identity mismatch: ${item.id}`);
    return { directory: packageRoot, archive, inspected };
  }
  // Overlap independent package reads, preserving the lock's discovery order.
  for (let offset = 0; offset < entries.length; offset += 8) {
    const batch = entries.slice(offset, offset + 8);
    const checked = await Promise.all(batch.map(inspect));
    batch.forEach((item, index) => locations.set(item.id, checked[index]!));
  }
  return locations;
}
