import { readFile, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { CliVersionMaintenanceDefinition } from "./cli-maintenance";
import { resolveLaunch, resolveLaunchCandidates } from "./transport/launch";

export const npmRegistry = "https://registry.npmjs.org";

async function packageManifest(path: string): Promise<{
  name?: string;
  version?: string;
  bin?: Record<string, string>;
}> {
  return JSON.parse(await readFile(join(path, "package.json"), "utf8"));
}

export async function npmInstaller(env: NodeJS.ProcessEnv) {
  for (const path of resolveLaunchCandidates("npm", env)) {
    try {
      const script = await realpath(
        process.platform === "win32"
          ? join(dirname(path), "node_modules", "npm", "bin", "npm-cli.js")
          : path,
      );
      if (
        basename(script) === "npm-cli.js" &&
        (await packageManifest(dirname(dirname(script)))).name === "npm"
      )
        return script;
    } catch {
      // Keep looking for a runnable npm CLI.
    }
  }
}

export function npmCliMaintenance({
  npmPackage,
  binName,
  releasesUrl,
}: {
  npmPackage: string;
  binName: string;
  releasesUrl: string;
}): CliVersionMaintenanceDefinition {
  return {
    releasesUrl,
    async latestVersion(signal) {
      const response = await fetch(
        `${npmRegistry}/${encodeURIComponent(npmPackage)}/latest`,
        { signal, redirect: "error" },
      );
      if (!response.ok) return;
      const data = (await response.json()) as {
        name?: string;
        version?: string;
      };
      if (data.name === npmPackage && typeof data.version === "string")
        return data.version;
    },
    async upgradePlan({ executable, installedVersion, latestVersion, env }) {
      const win = process.platform === "win32";
      try {
        const launch = resolveLaunch(executable, env);
        const entry = await realpath(launch.args[0] ?? launch.executable);
        const root = dirname(dirname(entry));
        const modules = resolve(root, ...npmPackage.split("/").map(() => ".."));
        const prefix = win ? dirname(modules) : dirname(dirname(modules));
        if (root !== join(prefix, win ? "" : "lib", "node_modules", npmPackage))
          return;
        const manifest = await packageManifest(root);
        const bin = manifest.bin?.[binName];
        if (
          manifest.name !== npmPackage ||
          manifest.version !== installedVersion ||
          typeof bin !== "string" ||
          !/^(?:\.\/)?bin\/[\w.-]+\.js$/.test(bin) ||
          entry !== resolve(root, bin)
        )
          return;
        const shim = resolveLaunch(
          win ? join(prefix, binName + ".cmd") : join(prefix, "bin", binName),
          env,
        );
        if ((await realpath(shim.args[0] ?? shim.executable)) !== entry) return;
        const script = await npmInstaller(env);
        if (!script) return;
        return {
          installKey: prefix,
          executable: script,
          args: [
            "install",
            "--global",
            "--prefix",
            prefix,
            "--registry",
            npmRegistry,
            "--no-fund",
            "--no-audit",
            `${npmPackage}@${latestVersion}`,
          ],
        };
      } catch {
        // An unrecognized, moved, or package-manager-linked installation stays manual.
      }
    },
  };
}
