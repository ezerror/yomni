import { createRequire } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, rename, rm, stat } from "node:fs/promises";
import { dirname, join, resolve, basename } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
const { decodePackage, PACKAGE_LIMIT } = createRequire(import.meta.url)(
  "../../packages/plugin-build/dist/package-codec.cjs",
);
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
async function lockedFile(path, bytes) {
  if ((await stat(path)).size !== bytes)
    throw new Error("Bundled plugin file size mismatch");
  return readFile(path);
}
function compare(a, b) {
  const aa = a.split(".").map(Number),
    bb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (aa[i] !== bb[i]) return aa[i] - bb[i];
  return 0;
}

export async function prepareBundledPackages(
  lockPath,
  destination,
  options = {},
) {
  const lock = JSON.parse(await readFile(lockPath, "utf8"));
  if (lock.format !== 1 || !Array.isArray(lock.plugins))
    throw new Error("Invalid bundled plugin lock");
  const directories = new Set(),
    ids = new Set();
  for (const item of lock.plugins) {
    if (
      !/^[a-z][a-z0-9-]*$/.test(item.directory) ||
      directories.has(item.directory) ||
      ids.has(item.id) ||
      !/^[a-f0-9]{64}$/.test(item.sha256) ||
      !Number.isInteger(item.bytes) ||
      item.bytes <= 0 ||
      item.bytes > PACKAGE_LIMIT ||
      !/^[\w.-]+\/[\w.-]+$/.test(item.repository) ||
      !/^[\w.-]+$/.test(item.tag) ||
      basename(item.asset) !== item.asset ||
      !/^[\w.-]+\.moderax$/.test(item.asset)
    ) {
      throw new Error("Invalid bundled plugin entry");
    }
    directories.add(item.directory);
    ids.add(item.id);
  }
  const staging = `${resolve(destination)}.staging-${randomUUID()}`;
  await mkdir(staging, { recursive: true });
  try {
    for (const item of lock.plugins) {
      let bytes;
      const cachePath = options.cacheDirectory
        ? join(options.cacheDirectory, `${item.sha256}.moderax`)
        : undefined;
      if (!options.packageDirectory && cachePath) {
        try {
          const cached = await lockedFile(cachePath, item.bytes);
          if (hash(cached) === item.sha256) bytes = cached;
        } catch (error) {
          if (error.code !== "ENOENT" && error.code !== undefined) throw error;
        }
      }
      if (options.packageDirectory) {
        bytes = await lockedFile(
          join(options.packageDirectory, item.asset),
          item.bytes,
        );
      } else if (bytes) {
        // Cached archives still pass all identity and compatibility checks below.
      } else if (item.private || (options.gh && !options.request)) {
        const download = join(staging, "downloads", item.directory);
        await mkdir(download, { recursive: true });
        await exec(
          options.gh || process.env.MODERA_GH_COMMAND || "gh",
          [
            "release",
            "download",
            item.tag,
            "--repo",
            item.repository,
            "--pattern",
            item.asset,
            "--dir",
            download,
          ],
          { maxBuffer: 1024 * 1024, timeout: 120_000, windowsHide: true },
        );
        bytes = await lockedFile(join(download, item.asset), item.bytes);
      } else {
        const response = await (options.request || fetch)(
          `https://github.com/${item.repository}/releases/download/${item.tag}/${item.asset}`,
          { signal: AbortSignal.timeout(120_000) },
        );
        if (!response.ok || !response.body)
          throw new Error(
            `Plugin download failed: ${item.id} HTTP ${response.status}`,
          );
        const chunks = [];
        let size = 0;
        try {
          for await (const chunk of response.body) {
            size += chunk.length;
            if (size > item.bytes)
              throw new Error("Plugin download exceeds locked size");
            chunks.push(Buffer.from(chunk));
          }
        } catch (error) {
          await response.body.cancel().catch(() => {});
          throw error;
        }
        bytes = Buffer.concat(chunks);
      }
      if (bytes.length !== item.bytes || hash(bytes) !== item.sha256)
        throw new Error(`Bundled plugin checksum mismatch: ${item.id}`);
      const value = decodePackage(bytes);
      if (
        value.manifest.id !== item.id ||
        value.manifest.version !== item.version
      )
        throw new Error("Bundled plugin identity mismatch");
      if (
        options.hostVersion &&
        (compare(options.hostVersion, value.compatibility.minHostVersion) < 0 ||
          compare(options.hostVersion, value.compatibility.maxHostVersion) >= 0)
      )
        throw new Error("Bundled plugin host version incompatible");
      const platform =
        options.platform || `${process.platform}-${process.arch}`;
      if (
        !value.compatibility.platforms.includes("any") &&
        !value.compatibility.platforms.includes(platform)
      ) {
        throw new Error("Bundled plugin platform incompatible");
      }
      if (cachePath && !options.packageDirectory) {
        await mkdir(dirname(cachePath), { recursive: true });
        const temporary = `${cachePath}.${randomUUID()}.tmp`;
        try {
          await writeFile(temporary, bytes, { flag: "wx" });
          await rename(temporary, cachePath);
        } finally {
          await rm(temporary, { force: true });
        }
      }
      const root = join(staging, item.directory);
      for (const [path, content] of Object.entries(value.files)) {
        await mkdir(dirname(join(root, path)), { recursive: true });
        await writeFile(join(root, path), content, { flag: "wx" });
      }
    }
    await rm(join(staging, "downloads"), { recursive: true, force: true });
    await mkdir(dirname(resolve(destination)), { recursive: true });
    const target = resolve(destination);
    const backup = `${target}.backup-${randomUUID()}`;
    let retained = false;
    try {
      await rename(target, backup);
      retained = true;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    try {
      await rename(staging, target);
    } catch (error) {
      if (retained) await rename(backup, target);
      throw error;
    }
    if (retained) await rm(backup, { recursive: true, force: true });
    return target;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
