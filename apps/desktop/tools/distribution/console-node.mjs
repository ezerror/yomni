import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import lockfile from "proper-lockfile";
import pin from "../../console-node.json" with { type: "json" };

const exec = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const windowsTools = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
export const CONSOLE_NODE_DIRECTORY = "console-node";
export const CONSOLE_NODE_MEMBERS = ["node.exe", "LICENSE"];
export const CONSOLE_NODE_EXECUTABLE_LIMIT = 128 * 1024 * 1024;

async function verifyFile(path, expected) {
  const info = await lstat(path);
  if (!info.isFile() || info.size > CONSOLE_NODE_EXECUTABLE_LIMIT)
    throw new Error(`Invalid console Node.js asset: ${path}`);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  if (hash.digest("hex") !== expected)
    throw new Error(`Console Node.js asset checksum mismatch: ${path}`);
}

async function verifyAssets(directory, hashes) {
  await verifyFile(join(directory, "LICENSE"), hashes.licenseSha256);
  await verifyFile(join(directory, "node.exe"), hashes.executableSha256);
}

/** Windows needs a console-subsystem Node executable for interactive ConPTY. */
export async function prepareWindowsConsoleNode(arch = process.arch) {
  const target = pin.windows[arch];
  if (!target || process.platform !== "win32")
    throw new Error(
      `Unsupported console Node.js build target: ${process.platform}/${arch}`,
    );
  const version = pin.version;
  const hashes = {
    version,
    executableSha256: target.executableSha256,
    licenseSha256: pin.licenseSha256,
  };
  const cache = join(root, "artifacts", CONSOLE_NODE_DIRECTORY, version, arch);
  const directory = join(cache, CONSOLE_NODE_DIRECTORY);
  await mkdir(directory, { recursive: true });
  const release = await lockfile.lock(cache, {
    stale: 30_000,
    retries: { retries: 1_200, factor: 1, minTimeout: 250 },
  });
  try {
    const ready = await verifyAssets(directory, hashes).then(
      () => true,
      (error) => {
        if (error.code && error.code !== "ENOENT") throw error;
        return false;
      },
    );
    if (!ready) {
      const scratch = await mkdtemp(join(cache, ".download-"));
      try {
        const archiveName = `node-v${version}-win-${target.target}`;
        const archive = join(scratch, archiveName + ".zip");
        // Pin to Node's signed release manifest. Copy only Node itself and its redistribution license.
        await exec(
          join(windowsTools, "curl.exe"),
          [
            "--fail",
            "--silent",
            "--show-error",
            "--retry",
            "2",
            "--max-time",
            "120",
            "--max-filesize",
            String(CONSOLE_NODE_EXECUTABLE_LIMIT),
            "--output",
            archive,
            `https://nodejs.org/dist/v${version}/${archiveName}.zip`,
          ],
          { windowsHide: true, timeout: 360_000 },
        );
        await verifyFile(archive, target.archiveSha256);
        await exec(
          join(windowsTools, "tar.exe"),
          [
            "-xf",
            archive,
            "-C",
            scratch,
            ...CONSOLE_NODE_MEMBERS.map((file) => `${archiveName}/${file}`),
          ],
          { windowsHide: true, timeout: 30_000 },
        );
        const extracted = join(scratch, archiveName);
        await verifyAssets(extracted, hashes);
        for (const filename of CONSOLE_NODE_MEMBERS)
          await rename(join(extracted, filename), join(directory, filename));
      } finally {
        const path = relative(cache, scratch);
        if (
          !path ||
          isAbsolute(path) ||
          path === ".." ||
          path.startsWith(".." + sep)
        )
          throw new Error("Unsafe console Node.js preparation directory");
        await rm(scratch, { recursive: true, force: true });
      }
    }
    return { directory, metadata: hashes };
  } finally {
    await release();
  }
}

export async function verifyPackagedConsoleNode(resources, runtime) {
  // Installers predating the console runtime have no metadata entry.
  if (runtime.consoleNode === undefined) return;
  const info = runtime.consoleNode;
  if (
    runtime.platform !== "win32" ||
    !Object.hasOwn(pin.windows, runtime.arch) ||
    !info ||
    typeof info.version !== "string" ||
    !/^\d+\.\d+\.\d+$/.test(info.version) ||
    ![info.executableSha256, info.licenseSha256].every(
      (hash) => typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash),
    )
  )
    throw new Error("Invalid packaged console Node.js metadata");
  await verifyAssets(join(resources, CONSOLE_NODE_DIRECTORY), info);
}
