import { join } from "node:path";
import { readBundledPluginLock } from "./bundled-plugin-packages";
import { inspectPluginPackage } from "./packages/inspect-package";
import { minimumHostVersion } from "@modera/contracts";

/** Shipped packages are prepared at build time; startup checks declarations/runtime only. */
export async function productPluginRoot(
  directory: string,
  hostVersion: string,
): Promise<string> {
  const lock = await readBundledPluginLock(directory);
  for (const item of lock.plugins) {
    if (
      item.platform !== process.platform ||
      item.arch !== process.arch ||
      item.modules !== process.versions.modules
    )
      throw new Error(`Bundled plugin runtime mismatch: ${item.id}`);
    const inspected = await inspectPluginPackage(
      join(directory, item.directory),
    );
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
  }
  return directory;
}
