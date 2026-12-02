import { createHash } from "node:crypto";
import {
  access,
  cp,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import lockfile from "proper-lockfile";

const require = createRequire(import.meta.url);
const executable = "YomniDev.exe";
const versionStrings = {
  FileDescription: "Yomni Dev",
  InternalName: "YomniDev",
  OriginalFilename: executable,
};

function runtimeExists(path) {
  return access(path).then(
    () => true,
    (error) => {
      if (error.code !== "ENOENT") throw error;
      return false;
    },
  );
}

/** Keep a branded development executable with the Electron resources it needs. */
export async function prepareWindowsDevRuntime() {
  const source = await realpath(require("electron"));
  const { size, mtimeNs } = await stat(source, { bigint: true });
  const runtimeKey = createHash("sha256")
    .update(
      JSON.stringify([source, String(size), String(mtimeNs), versionStrings]),
    )
    .digest("hex")
    .slice(0, 16);
  const cachePath = fileURLToPath(
    new URL("../artifacts/dev-runtime", import.meta.url),
  );
  await mkdir(cachePath, { recursive: true });
  const cache = await realpath(cachePath);
  const runtime = join(cache, runtimeKey);
  const target = join(runtime, executable);
  if (await runtimeExists(target)) return target;

  const unlock = await lockfile.lock(runtime, {
    realpath: false,
    stale: 30_000,
    retries: { retries: 240, factor: 1, minTimeout: 250 },
  });
  try {
    if (await runtimeExists(target)) return target;
    const { resedit } = await import("@electron/packager/resedit");
    const staging = await mkdtemp(join(cache, ".stage-"));
    try {
      await cp(dirname(source), staging, { recursive: true });
      const stagedExecutable = join(staging, executable);
      await rename(join(staging, basename(source)), stagedExecutable);
      await resedit(stagedExecutable, { win32Metadata: versionStrings });
      await rename(staging, runtime);
    } catch (error) {
      if ((await realpath(staging)) === staging)
        await rm(staging, { recursive: true, force: true });
      throw error;
    }
    return target;
  } finally {
    await unlock();
  }
}
