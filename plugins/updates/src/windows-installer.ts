import { openSync, closeSync } from "node:fs";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, cp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { AppRelease } from "@yomni/contracts/updates";
export async function installedWindowsApplication(
  packaged: boolean,
  exe = process.execPath,
): Promise<boolean> {
  if (!packaged || process.platform !== "win32" || process.arch !== "x64")
    return false;
  try {
    await access(join(dirname(exe), "Uninstall Yomni.exe")).catch(() =>
      access(join(dirname(exe), "Uninstall PAL.exe")),
    );
    await access(join(dirname(exe), "resources/update-helper/YomniUpdate.exe"));
    return true;
  } catch {
    return false;
  }
}
export async function prepareWindowsUpdate(
  directory: string,
  installer: string,
  asset: AppRelease["assets"][number],
  version: string,
  exe = process.execPath,
): Promise<void> {
  if (process.platform !== "win32")
    throw new Error("Windows installer required");
  const root = resolve(directory);
  if (
    dirname(resolve(installer)) !== root ||
    !["yomni.exe", "pal.exe"].includes(exe.split(/[\\/]/).pop()!.toLowerCase())
  )
    throw new Error("Invalid update handoff path");
  await mkdir(root, { recursive: true });
  const helper = join(root, `YomniUpdate-${randomUUID()}.exe`),
    plan = join(root, "install-plan.json"),
    ready = join(root, "helper-ready");
  await cp(join(dirname(exe), "resources/update-helper/YomniUpdate.exe"), helper);
  await rm(ready, { force: true });
  await rm(join(root, "install-result.json"), { force: true });
  await writeFile(
    plan,
    JSON.stringify({
      directory: root,
      installer: resolve(installer),
      exe,
      hostExe: process.execPath,
      version,
      sha256: asset.sha256,
      bytes: asset.bytes,
      pid: process.pid,
    }),
  );
  const logPath = join(root, "install-helper.log"),
    log = openSync(logPath, "a");
  const child = spawn(helper, [plan], {
    detached: true,
    windowsHide: true,
    stdio: ["ignore", log, log],
  });
  child.once("close", () => closeSync(log));
  let failure: Error | undefined;
  child.once("error", (error) => {
    failure = error;
  });
  child.unref();
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (failure) throw failure;
    try {
      if ((await readFile(ready, "utf8")).trim() === "ready") return;
    } catch {}
    if (child.exitCode !== null)
      throw new Error(
        `Update helper exited before installation was prepared (${child.exitCode}): ` +
          (await readFile(logPath, "utf8")).slice(-2000) +
          " " +
          (await readFile(join(root, "install-result.json"), "utf8").catch(
            () => "",
          )),
      );
    await new Promise((done) => setTimeout(done, 100));
  }
  child.kill();
  throw new Error("Update installation helper did not become ready");
}
