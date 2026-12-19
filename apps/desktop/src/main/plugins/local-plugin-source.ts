import { profileStartup } from "../infrastructure/startup-profile";
import { realpath } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { lightweightModule, type PluginSource } from "@yomni/plugin-host";
import {
  hostCompatibilityIssues,
  type ValidatedPluginPackage,
} from "@yomni/contracts";
import { frontendAssets } from "./frontend-assets";
import { loadNodePlugin } from "./packages/node-module";
import { inspectPluginPackage } from "./packages/inspect-package";
import { installationBoundary } from "./packages/installation-boundary";
import { readRevisionFiles, revisionDigest } from "./plugin-revisions";
import { developmentPackageDigest } from "./packages/development-package";

export interface LocalPluginSourceOptions {
  readonly revision?: string | undefined;
  readonly development?: string | undefined;
  /** The release lock maps this source to an immutable archive entry. */
  readonly archive?: boolean | undefined;
  /** Installed catalogs may defer resource/integrity checks until code or assets are requested. */
  readonly discovery?: "metadata" | "verified";
}

/** Manifest discovery never evaluates plugin code. Local code loads only after explicit enable. */
export async function localPluginSource(
  directory: string,
  verification: LocalPluginSourceOptions = {},
  inspectedAtStartup?: ValidatedPluginPackage,
): Promise<PluginSource> {
  const root = await realpath(directory);
  let boundary:
    | Promise<Awaited<ReturnType<typeof installationBoundary>>>
    | undefined;
  const installationForSource = () => (boundary ??= installationBoundary(root));
  const verify = async () => {
    // Metadata discovery reads no receipt or dependency/revision inventory.
    const installation = await installationForSource();
    const checked = await installation?.check();
    if (
      verification.development &&
      (await developmentPackageDigest(root)) !== verification.development
    )
      throw new Error("Development deployment changed");
    if (verification.revision) {
      const files = await readRevisionFiles(root);
      if (revisionDigest(files) !== verification.revision)
        throw new Error("Installed revision content changed");
    }
    // Only the exact inspected package can supply the declaration. Bundle
    // members have a distinct package.json and need their own inspection.
    return checked?.packageRoot === root ? checked.inspected : undefined;
  };
  const metadataOnly = verification.discovery === "metadata";
  const archive = verification.archive ?? false;
  const verifiedPackage = metadataOnly ? undefined : await verify();
  const inspected =
    inspectedAtStartup ?? verifiedPackage ??
    (await profileStartup("plugin.declaration", () =>
      inspectPluginPackage(root, { validateResources: !metadataOnly, archive }),
    ));
  const { manifest } = inspected;
  const declaration = JSON.stringify(inspected);
  const readAsset = frontendAssets(root, manifest, archive);
  let frontendReadCheck: Promise<void> | undefined;
  const readFrontend: NonNullable<PluginSource["readFrontend"]> = async (
    name,
    path,
  ) => {
    // Parallel module imports within one immutable installation can share the
    // in-flight declaration check. Never retain a settled check, even on error.
    if (
      (archive && inspectedAtStartup) ||
      (!verification.development &&
        !verification.revision &&
        (await installationForSource()))
    ) {
      await (frontendReadCheck ??= validate().finally(() => {
        frontendReadCheck = undefined;
      }));
    } else {
      await validate();
    }
    return readAsset(name, path);
  };
  const validate = async () => {
    const current = (await verify()) ?? (await inspectPluginPackage(root, { archive }));
    if (JSON.stringify(current) !== declaration)
      throw new Error("Plugin declaration changed; import the package again");
  };

  const issues = hostCompatibilityIssues(manifest);
  if (issues.length) throw new Error(issues.join("; "));
  if (manifest.kind === "skill")
    throw new Error(
      "Skill packages must be imported as SKILL.md, not executable plugins",
    );
  if (manifest.bundle)
    return {
      manifest,
      resourcePath: root,
      verify: validate,
      load: async () => {
        await validate();
        return { activate: async () => ({}) };
      },
    };
  if (manifest.lightweight)
    return {
      manifest,
      resourcePath: root,
      readFrontend,
      verify: validate,
      load: async () => {
        await validate();
        return lightweightModule(manifest);
      },
    };
  let main: string | undefined;
  const entryPath = async () => {
    const current = await realpath(join(root, manifest.main));
    const inside = relative(root, current);
    if (inside.startsWith("..") || isAbsolute(inside))
      throw new Error("Plugin entry must stay inside its directory");
    if (main && current !== main) throw new Error("Plugin entry path changed");
    return (main ??= current);
  };
  if (!metadataOnly) await entryPath();
  const prepare = async () => {
    await validate();
    return entryPath();
  };
  return {
    manifest,
    resourcePath: root,
    readFrontend,
    verify: async () => {
      await prepare();
    },
    async load() {
      const started = performance.now();
      const main = await profileStartup("plugin.load.verify", prepare, {
        pluginId: manifest.id,
      });
      const verified = performance.now();
      const module = await profileStartup(
        "plugin.module",
        () => loadNodePlugin(main, inspected.package.type),
        { pluginId: manifest.id },
      );
      if (
        (process.env.YOMNI_STARTUP_PROFILE ??
          process.env.YOMNI_STARTUP_PROFILE) === "1"
      )
        console.info(
          "[yomni.plugin.load]",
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
