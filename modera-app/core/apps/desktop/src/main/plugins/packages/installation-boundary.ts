import { access, readFile, realpath } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import {
  inspectPluginInstallation,
  verifyPluginInstallation,
} from "./offline-installation";
import { packageDigest } from "./installation-tree";

/** Extra integrity enforcement for packages living inside an immutable installation.
 * This never grants trust: normal plugin approval and runtime authorization still apply.
 */
export async function installationBoundary(packageRoot: string) {
  let parent = packageRoot;
  for (let depth = 0; depth < 10; depth++) {
    const generation = basename(parent);
    if (/^[a-f0-9]{64}$/.test(generation)) {
      const exists = await access(join(parent, "receipt.json")).then(
        () => true,
        () => false,
      );
      if (exists) {
        const directory = parent;
        let snapshot: Awaited<ReturnType<typeof verifyPluginInstallation>>;
        let frontendVerification: Promise<unknown> | undefined;
        const verify = async () => {
          const result = await verifyPluginInstallation(directory, generation);
          const expected = await realpath(
            join(directory, "node_modules", result.receipt.packageName),
          );
          if (expected !== packageRoot || !result.ready)
            throw new Error(
              "Plugin installation is not ready or has a different package root",
            );
          snapshot = result;
          return result;
        };
        return {
          generation,
          async inspect() {
            const result = await inspectPluginInstallation(
              directory,
              generation,
            );
            if (
              !result.ready ||
              (await realpath(
                join(directory, "node_modules", result.receipt.packageName),
              )) !== packageRoot
            )
              throw new Error(
                "Plugin installation metadata has a different package root",
              );
          },
          verify,
          async file(path: string, body: Uint8Array) {
            if (!snapshot) {
              frontendVerification ??= verify().catch((error) => {
                frontendVerification = undefined;
                throw error;
              });
              await frontendVerification;
            }
            if (
              !snapshot ||
              packageDigest(await readFile(join(directory, "receipt.json"))) !==
                generation
            )
              throw new Error("Plugin receipt changed");
            const file = relative(
              directory,
              await realpath(join(packageRoot, path)),
            ).replaceAll("\\", "/");
            const expected = snapshot.receipt.files.find(
              (entry) => entry.path === file,
            );
            if (
              !expected ||
              !("sha256" in expected) ||
              expected.sha256 !== packageDigest(body)
            )
              throw new Error("Plugin frontend content changed");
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
