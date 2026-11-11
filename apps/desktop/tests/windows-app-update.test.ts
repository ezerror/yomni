import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  buildWindowsUpdateHelper,
  buildLegacyLauncher,
} from "../tools/distribution/build-update-helper.mjs";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { build } from "esbuild";
const exec = promisify(execFile);
it("keeps silent installation destination last and waits for the host before replacement", () => {
  const source = readFileSync(
    resolve("tools/distribution/update-helper.cs"),
    "utf8",
  );
  expect(source).toContain("host.WaitForExit(120000)");
  expect(source).toContain('"/S /currentuser /D=" + target');
  expect(source).toContain("SHA256.Create()");
  expect(source).toContain("Installed version does not match");
});
it.skipIf(process.platform !== "win32").each(["Yomni.exe", "PAL.exe"])(
  "runs the Windows handoff from %s with spaces in paths, verifies the version and restarts",
  async (executable) => {
    const root = await mkdtemp(join(tmpdir(), "pal windows update "));
    const application = join(root, "app with spaces"),
      directory = join(root, "download cache");
    await mkdir(application);
    await mkdir(directory);
    const exe = join(application, executable),
      installer = join(directory, "Yomni-Setup-0.1.1-x64.exe");
    const compile = join(root, "compile.ps1");
    await writeFile(
      compile,
      `Add-Type -TypeDefinition @'\nusing System; using System.IO; public class FixturePal { public static int Main() { File.WriteAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"restarted"),"ok"); return 0; } }\n'@ -OutputAssembly '${exe.replaceAll("'", "''")}' -OutputType ConsoleApplication\nAdd-Type -TypeDefinition @'\nusing System; using System.IO; public class FixtureInstaller { public static int Main() { string line=Environment.CommandLine; int at=line.IndexOf("/D="); if(at<0 || !line.Contains("/S")) return 4; string dest=line.Substring(at+3).Trim(); Directory.CreateDirectory(Path.Combine(dest,"resources","app")); File.WriteAllText(Path.Combine(dest,"resources","app","package.json"),"{\\\"version\\\":\\\"0.1.1\\\"}"); File.WriteAllText(Path.Combine(dest,"installer-arguments"),line); return 0; } }\n'@ -OutputAssembly '${installer.replaceAll("'", "''")}' -OutputType ConsoleApplication`,
      "utf8",
    );
    const powershell = join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32/WindowsPowerShell/v1.0/powershell.exe",
    );
    try {
      await exec(
        powershell,
        [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          compile,
        ],
        { windowsHide: true },
      );
      await buildWindowsUpdateHelper(
        join(application, "resources/update-helper"),
      );
      const module = join(root, "helper.cjs");
      await build({
        entryPoints: [
          resolve("../../plugins/updates/src/windows-installer.ts"),
        ],
        outfile: module,
        bundle: true,
        platform: "node",
        format: "cjs",
        logLevel: "silent",
      });
      const sha256 = createHash("sha256")
        .update(await readFile(installer))
        .digest("hex");
      const driver = join(root, "driver.cjs");
      await writeFile(
        driver,
        `const {prepareWindowsUpdate}=require(${JSON.stringify(module)}); prepareWindowsUpdate(${JSON.stringify(directory)},${JSON.stringify(installer)},{sha256:${JSON.stringify(sha256)},bytes:${(await readFile(installer)).length}},"0.1.1",${JSON.stringify(exe)}).then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)});`,
      );
      await exec(process.execPath, [driver], { windowsHide: true });
      await expect
        .poll(
          async () => {
            try {
              return await readFile(
                join(directory, "install-result.json"),
                "utf8",
              );
            } catch {
              return "";
            }
          },
          { timeout: 15000 },
        )
        .not.toBe("");
      const preliminary = JSON.parse(
        (
          await readFile(join(directory, "install-result.json"), "utf8")
        ).replace(/^\uFEFF/, ""),
      );
      expect(preliminary.error ?? preliminary.success).toBe(true);
      await expect
        .poll(
          async () => {
            try {
              return await readFile(join(application, "restarted"), "utf8");
            } catch {
              return "";
            }
          },
          { timeout: 5000 },
        )
        .toBe("ok");
      const result = JSON.parse(
        (
          await readFile(join(directory, "install-result.json"), "utf8")
        ).replace(/^\uFEFF/, ""),
      );
      expect(result.success).toBe(true);
      expect(
        await readFile(join(application, "installer-arguments"), "utf8"),
      ).toContain(`/D=${application}`);
      if (executable === "Yomni.exe") {
        await buildLegacyLauncher(application);
        await exec(
          join(application, "PAL.exe"),
          ["path with spaces", 'a"b', "trailing\\"],
          { windowsHide: true },
        );
      }
    } finally {
      if (
        !(
          process.env.YOMNI_KEEP_UPDATE_TEST ?? process.env.PAL_KEEP_UPDATE_TEST
        )
      )
        await rm(root, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 100,
        });
    }
  },
  30000,
);
