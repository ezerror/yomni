import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, access } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
export async function buildWindowsUpdateHelper(directory) {
  if (process.platform !== "win32")
    throw new Error("The update helper build requires Windows");
  const framework = join(
    process.env.SystemRoot || "C:/Windows",
    "Microsoft.NET/Framework64/v4.0.30319",
  );
  const compiler = join(framework, "csc.exe");
  await access(compiler);
  await mkdir(directory, { recursive: true });
  const output = join(directory, "YomniUpdate.exe");
  await promisify(execFile)(
    compiler,
    [
      "/nologo",
      "/target:exe",
      "/platform:x64",
      "/optimize+",
      "/r:System.Runtime.Serialization.dll",
      `/out:${output}`,
      join(dirname(fileURLToPath(import.meta.url)), "update-helper.cs"),
    ],
    { windowsHide: true, maxBuffer: 1024 * 1024 },
  );
  return output;
}

export async function buildLegacyLauncher(directory) {
  const compiler = join(
    process.env.SystemRoot || "C:/Windows",
    "Microsoft.NET/Framework64/v4.0.30319/csc.exe",
  );
  await access(compiler);
  const output = join(directory, "PAL.exe");
  await promisify(execFile)(
    compiler,
    [
      "/nologo",
      "/target:winexe",
      "/platform:x64",
      "/optimize+",
      `/out:${output}`,
      join(dirname(fileURLToPath(import.meta.url)), "legacy-launcher.cs"),
    ],
    { windowsHide: true, maxBuffer: 1024 * 1024 },
  );
  return output;
}
