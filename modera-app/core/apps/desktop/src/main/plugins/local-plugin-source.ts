import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import {
  parsePluginManifest,
  lightweightModule,
  type PluginSource,
} from "@modera/plugin-host";
import { hostCompatibilityIssues, type PluginModule } from "@modera/contracts";
import { frontendAssets } from "./frontend-assets";
import { loadPluginModule } from "./host-modules";
import { readRevisionFiles, revisionDigest } from "./plugin-revisions";
import { readPackageTree, treeDigest } from "./plugin-package";

/** Manifest discovery never evaluates plugin code. Local code loads only after explicit enable. */
export async function localPluginSource(
  directory: string,
  expectedDigest?: string,
  packageDigest?: string,
): Promise<PluginSource> {
  const root = await realpath(directory);
  const verify = async () => {
    if (packageDigest) {
      const files = await readPackageTree(root);
      if (treeDigest(files) !== packageDigest)
        throw new Error("Installed package content changed");
      return Object.fromEntries(
        Object.entries(files).map(([path, bytes]) => [
          path,
          bytes.toString("utf8"),
        ]),
      );
    }
    if (!expectedDigest) return undefined;
    const files = await readRevisionFiles(root);
    if (revisionDigest(files) !== expectedDigest)
      throw new Error("Installed revision content changed");
    return files;
  };
  await verify();
  const content = await readFile(join(root, "plugin.json"), "utf8");
  if (content.length > 256_000) throw new Error("Plugin manifest too large");
  const manifest = parsePluginManifest(JSON.parse(content));
  const issues = hostCompatibilityIssues(manifest);
  if (issues.length) throw new Error(issues.join("; "));
  if (manifest.kind === "skill")
    throw new Error(
      "Skill packages must be imported as SKILL.md, not executable plugins",
    );
  if (manifest.lightweight)
    return {
      manifest,
      resourcePath: root,
      readFrontend: async (...args) => {
        await verify();
        return frontendAssets(root, manifest)(...args);
      },
      load: async () => {
        if ((await readFile(join(root, "plugin.json"), "utf8")) !== content)
          throw new Error(
            "Manifest changed; remove and import the plugin again",
          );
        await verify();
        return lightweightModule(manifest);
      },
    };
  if (!manifest.main.endsWith(".cjs"))
    throw new Error("Local plugins must use a compiled .cjs entry point");
  const main = await realpath(join(root, manifest.main));
  const inside = relative(root, main);
  if (inside.startsWith("..") || isAbsolute(inside))
    throw new Error("Plugin entry must stay inside its directory");
  return {
    manifest,
    resourcePath: root,
    readFrontend: async (...args) => {
      await verify();
      return frontendAssets(root, manifest)(...args);
    },
    async load() {
      if ((await readFile(join(root, "plugin.json"), "utf8")) !== content)
        throw new Error("Manifest changed; remove and import the plugin again");
      if ((await realpath(join(root, manifest.main))) !== main)
        throw new Error("Plugin entry path changed");
      // Loaded with the host's module paths appended so a plugin installed
      // anywhere can require the modules the host provides.
      const files = await verify();
      return loadPluginModule(
        main,
        undefined,
        files?.[manifest.main],
      ) as PluginModule;
    },
  };
}
