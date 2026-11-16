import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { PluginInstallationService } from "../../src/main/plugins/packages/plugin-installation-service";
import { packOfflineInstallation } from "../../src/main/plugins/packages/offline-installation";
import { packageDigest } from "../../src/main/plugins/packages/package-digest";

/** Invoked with the actual desktop Electron executable in run-as-node mode. */
async function main(signal: AbortSignal) {
  const [archive, cache, output, resultFile, approvalJson] =
    process.argv.slice(2);
  const approvedBuilds: unknown = approvalJson ? JSON.parse(approvalJson) : [];
  if (
    !Array.isArray(approvedBuilds) ||
    approvedBuilds.some((value) => typeof value !== "string")
  )
    throw new Error(
      "Dependency build approvals must be exact package versions",
    );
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
  const installer = new PluginInstallationService(
    resolve(cache),
    "https://registry.npmjs.org/",
  );
  const prepared = await installer.installTarball(
    resolve(archive),
    packageDigest(await readFile(archive)),
    signal,
    (line) => process.stdout.write(line),
    undefined,
    approvedBuilds,
    {
      ...((process.env.YOMNI_PLUGIN_PREPARE_OFFLINE ??
        process.env.YOMNI_PLUGIN_PREPARE_OFFLINE) === "1"
        ? { offline: true }
        : {}),
      network: Object.fromEntries(
        (["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"] as const)
          .filter((key) => process.env[key] !== undefined)
          .map((key) => [key, process.env[key]!]),
      ),
    },
  );
  if (!prepared.ready)
    throw new Error(
      `Dependency preparation approval required: ${prepared.receipt.blockedScripts.join(", ")}`,
    );
  signal.throwIfAborted();
  await mkdir(output, { recursive: true });
  const filename = `${prepared.receipt.id}-${prepared.receipt.version}-${process.platform}-${process.arch}-${process.versions.modules}-${prepared.generation.slice(0, 12)}.yomni.tgz`;
  const packed = await packOfflineInstallation(
    prepared.directory,
    prepared.generation,
    join(output, filename),
  );
  signal.throwIfAborted();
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
const controller = new AbortController();
const cancel = () =>
  controller.abort(new Error("Offline preparation cancelled"));
process.once("SIGINT", cancel);
process.once("SIGTERM", cancel);
void main(controller.signal)
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
  });
