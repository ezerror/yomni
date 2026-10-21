import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { PluginInstallationService } from "../../apps/desktop/src/main/plugins/packages/plugin-installation-service";
import { packOfflineInstallation } from "../../apps/desktop/src/main/plugins/packages/offline-installation";
import { packageDigest } from "../../apps/desktop/src/main/plugins/packages/installation-tree";

/** Invoked with the actual desktop Electron executable in run-as-node mode. */
async function main() {
  const [archive, cache, output, resultFile] = process.argv.slice(2);
  if (
    !archive ||
    !cache ||
    !output ||
    !resultFile ||
    !process.versions.electron
  )
    throw new Error(
      "Offline preparation requires the target Electron runtime and archive/cache/output/result paths",
    );
  const signal = AbortSignal.timeout(300_000);
  const installer = new PluginInstallationService(
    resolve(cache),
    "https://registry.npmjs.org/",
  );
  const prepared = await installer.installTarball(
    resolve(archive),
    packageDigest(await readFile(archive)),
    signal,
    (line) => process.stdout.write(line),
  );
  if (!prepared.ready)
    throw new Error(
      `Dependency preparation approval required: ${prepared.receipt.blockedScripts.join(", ")}`,
    );
  await mkdir(output, { recursive: true });
  const filename = `${prepared.receipt.id}-${prepared.receipt.version}-${process.platform}-${process.arch}-${process.versions.modules}-${prepared.generation.slice(0, 12)}.pal.tgz`;
  const packed = await packOfflineInstallation(
    prepared.directory,
    prepared.generation,
    join(output, filename),
  );
  await writeFile(
    resultFile,
    JSON.stringify(
      {
        ...packed,
        package: filename,
        packageName: prepared.receipt.packageName,
        platform: process.platform,
        arch: process.arch,
        modules: process.versions.modules,
      },
      null,
      2,
    ) + "\n",
  );
}
let timeout: ReturnType<typeof setTimeout>;
void Promise.race([
  main(),
  new Promise<never>((_, reject) => {
    timeout = setTimeout(
      () => reject(new Error("Offline preparation timed out")),
      360_000,
    );
  }),
])
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => clearTimeout(timeout));
