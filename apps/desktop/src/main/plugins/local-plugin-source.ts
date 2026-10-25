import { profileStartup } from "../infrastructure/startup-profile";
import { realpath } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { lightweightModule, type PluginSource } from "@anypal/plugin-host";
import { hostCompatibilityIssues } from "@anypal/contracts";
import { frontendAssets } from "./frontend-assets";
import { loadNodePlugin } from "./packages/node-module";
import { inspectPluginPackage } from "./packages/inspect-package";
import { installationBoundary } from "./packages/installation-boundary";
import { readRevisionFiles, revisionDigest } from "./plugin-revisions";
import { developmentPackageDigest } from "./packages/development-package";

/** Manifest discovery never evaluates plugin code. Local code loads only after explicit enable. */
export async function localPluginSource(
  directory: string,
  verification: {
    revision?: string | undefined;
    development?: string | undefined;
  } = {},
): Promise<PluginSource> {
  const root = await realpath(directory);
  const installation = await installationBoundary(root);
  const verify = async () => {
    if (installation) await installation.check();
    if (
      verification.development &&
      (await developmentPackageDigest(root)) !== verification.development
    )
      throw new Error("Development deployment changed");
    if (!verification.revision) return undefined;
    const files = await readRevisionFiles(root);
    if (revisionDigest(files) !== verification.revision)
      throw new Error("Installed revision content changed");
    return files;
  };
  await verify();
  const inspected = await profileStartup("plugin.declaration", () =>
    inspectPluginPackage(root),
  );
  const { manifest } = inspected;
  const readFrontend: NonNullable<PluginSource["readFrontend"]> = async (
    name,
    path,
  ) => {
    if (!installation) await verify();
    const result = await frontendAssets(root, manifest)(name, path);
    return result;
  };
  const unchanged = async () => {
    if (
      JSON.stringify(await inspectPluginPackage(root)) !==
      JSON.stringify(inspected)
    )
      throw new Error("Plugin declaration changed; import the package again");
  };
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
      readFrontend,
      load: async () => {
        await unchanged();
        await verify();
        return lightweightModule(manifest);
      },
    };
  const main = await realpath(join(root, manifest.main));
  const inside = relative(root, main);
  if (inside.startsWith("..") || isAbsolute(inside))
    throw new Error("Plugin entry must stay inside its directory");
  return {
    manifest,
    resourcePath: root,
    readFrontend,
    async load() {
      await unchanged();
      if ((await realpath(join(root, manifest.main))) !== main)
        throw new Error("Plugin entry path changed");
      const started = performance.now();
      await profileStartup("plugin.load.verify", verify, {
        pluginId: manifest.id,
      });
      const verified = performance.now();
      const module = await profileStartup(
        "plugin.module",
        () => loadNodePlugin(main, inspected.package.type),
        { pluginId: manifest.id },
      );
      if (process.env.PAL_STARTUP_PROFILE === "1")
        console.info(
          "[pal.plugin.load]",
          JSON.stringify({
            id: manifest.id,
            verificationMs: Math.round(verified - started),
            moduleMs: Math.round(performance.now() - verified),
          }),
        );
      return module;
    },
  };
}
