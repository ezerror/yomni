import { access, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { readPluginInstallation } from "./offline-installation";
import { inspectBundleMembers } from "./bundle-members";

/** Identity and readiness checks for a managed package installation.
 * This never grants trust: normal plugin approval and runtime authorization still apply.
 */
export async function installationBoundary(packageRoot: string) {
  let parent = packageRoot;
  for (;;) {
    const generation = basename(parent);
    if (/^[a-f0-9]{64}$/.test(generation)) {
      const exists = await access(join(parent, "receipt.json")).then(
        () => true,
        () => false,
      );
      if (exists) {
        const directory = parent;
        return {
          generation,
          async check() {
            const result = await readPluginInstallation(directory, generation);
            const expected = await realpath(
              join(directory, "node_modules", result.receipt.packageName),
            );
            const member =
              expected !== packageRoot && result.manifest.bundle
                ? (
                    await inspectBundleMembers(
                      expected,
                      directory,
                      result.manifest,
                    )
                  ).find((item) => item.folder === packageRoot)
                : undefined;
            if ((expected !== packageRoot && !member) || !result.ready)
              throw new Error(
                "Plugin installation is not ready or has a different package root",
              );
            return { ...result, member };
          },
        };
      }
    }
    const next = dirname(parent);
    if (next === parent) break;
    parent = next;
  }
  return undefined;
}
