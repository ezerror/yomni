import { createRequire } from "node:module";
import { realpath } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import type { PluginManifest } from "@anypal/contracts";
import { inspectPluginPackage } from "./inspect-package";

/** Resolve declared package members using Node's production dependency lookup, without importing code. */
export async function inspectBundleMembers(
  folder: string,
  boundary: string,
  manifest: PluginManifest,
) {
  const found = new Map<
    string,
    { folder: string; manifest: PluginManifest; packageName: string }
  >();
  const visiting = new Set<string>();
  const visit = async (directory: string, owner: PluginManifest) => {
    if (!owner.bundle) return;
    if (visiting.has(owner.id)) throw new Error("Circular bundle composition");
    visiting.add(owner.id);
    for (const member of owner.bundle.members) {
      if (!member.packageName) continue;
      const paths =
        createRequire(join(directory, "package.json")).resolve.paths(
          member.packageName,
        ) ?? [];
      let folder: string | undefined;
      for (const path of paths) {
        const candidate = await realpath(join(path, member.packageName)).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT" && error.code !== "ENOTDIR")
              throw error;
            return undefined;
          },
        );
        if (!candidate) continue;
        const inside = relative(boundary, candidate);
        if (inside.startsWith("..") || isAbsolute(inside))
          throw new Error("Bundle member is outside the prepared package");
        folder = candidate;
        break;
      }
      if (!folder)
        throw new Error(
          "Bundle member package is missing: " + member.packageName,
        );
      const inspected = await inspectPluginPackage(folder);
      if (
        inspected.package.name !== member.packageName ||
        inspected.manifest.id !== member.id ||
        inspected.manifest.version !== member.version
      )
        throw new Error(
          "Bundle member identity differs from its declaration: " + member.id,
        );
      const previous = found.get(member.id);
      if (
        previous &&
        JSON.stringify(previous.manifest) !== JSON.stringify(inspected.manifest)
      )
        throw new Error("Conflicting bundle member: " + member.id);
      found.set(member.id, {
        folder,
        manifest: inspected.manifest,
        packageName: member.packageName,
      });
      await visit(folder, inspected.manifest);
    }
    visiting.delete(owner.id);
  };
  await visit(folder, manifest);
  return [...found.values()];
}
