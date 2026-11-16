import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stringify } from "yaml";
import { parsePluginNpmPackage } from "@yomni/plugin-host";
import type { PluginNpmPackage } from "@yomni/contracts";

export interface PluginInstallWorkspace {
  readonly plugin: PluginNpmPackage;
  readonly packageJson: string;
  readonly workspaceYaml: string;
  readonly npmrc: string;
}

/** A fresh, host-owned pnpm root; plugin package configuration is never its policy. */
export function planPluginInstallWorkspace(
  packageInput: unknown,
  registryInput: string,
): PluginInstallWorkspace {
  const plugin = parsePluginNpmPackage(packageInput);
  const registry = new URL(registryInput);
  if (
    registry.protocol !== "https:" ||
    registry.username ||
    registry.password ||
    registry.search ||
    registry.hash ||
    /[\r\n]/.test(registryInput)
  )
    throw new Error("Plugin registry must be an HTTPS URL without credentials");
  const packageJson =
    JSON.stringify(
      {
        name: "yomni-plugin-installation",
        version: "0.0.0",
        private: true,
        dependencies: { [plugin.name]: plugin.version },
      },
      null,
      2,
    ) + "\n";
  const workspaceYaml = stringify({
    // No package-manager switching, plugin hooks or lifecycle execution during
    // preparation. A later explicit script approval stage has its own policy.
    managePackageManagerVersions: false,
    ignorePnpmfile: true,
    ignoreScripts: true,
    autoInstallPeers: false,
    strictPeerDependencies: true,
    engineStrict: true,
    nodeLinker: "isolated",
    hoist: false,
    packageImportMethod: "copy",
  });
  return {
    plugin,
    packageJson,
    workspaceYaml,
    npmrc: `registry=${registry.href.endsWith("/") ? registry.href : registry.href + "/"}\n`,
  };
}

/** Refuse existing roots, including links: this helper never edits a live installation. */
export async function createPluginInstallWorkspace(
  directory: string,
  plan: PluginInstallWorkspace,
): Promise<void> {
  await mkdir(directory);
  // Deliberately do not copy package scripts, pnpm settings, hooks, devDependencies,
  // or arbitrary files from a plugin checkout into the installer-owned root.
  await writeFile(join(directory, "package.json"), plan.packageJson, {
    flag: "wx",
  });
  await writeFile(join(directory, "pnpm-workspace.yaml"), plan.workspaceYaml, {
    flag: "wx",
  });
  await writeFile(join(directory, ".npmrc"), plan.npmrc, {
    flag: "wx",
    mode: 0o600,
  });
}
