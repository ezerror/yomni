import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
  realpath,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parse, stringify } from "yaml";
import {
  createPluginInstallWorkspace,
  planPluginInstallWorkspace,
} from "./install-workspace";
import { inspectNpmTarball } from "./npm-tarball";
import { inspectPluginPackage } from "./inspect-package";
import {
  scanInstallationLayout,
  removeInstallationLinks,
  restoreInstallationLinks,
  removeFailedOptionalLinks,
  type InstallationLink,
} from "./installation-layout";
import { packageDigest } from "./package-digest";
import {
  PLUGIN_PNPM_VERSION,
  runPluginPnpm,
  type PluginPnpmNetwork,
} from "./pnpm-runner";
import { fetchNpmPlugin } from "./npm-source";

export interface PluginInstallationReceipt {
  format: 3;
  id: string;
  packageName: string;
  version: string;
  npmSha256: string;
  pnpm: string;
  platform: string;
  arch: string;
  modules: string;
  links: InstallationLink[];
  manifest: import("@yomni/contracts").PluginManifest;
  lockSha256: string;
  blockedScripts: string[];
}

/** Installer has no command handlers or plugin business. Its caller owns authorization. */
export class PluginInstallationService {
  private readonly busy = new Set<string>();
  constructor(
    private readonly root: string,
    private readonly registry: string,
  ) {}

  async installRegistry(
    name: string,
    version: string,
    signal: AbortSignal,
    onOutput?: (text: string) => void,
  ) {
    const fetched = await fetchNpmPlugin(name, version, this.registry, signal);
    await mkdir(this.root, { recursive: true });
    const download = await mkdtemp(
      join(await realpath(this.root), ".download-"),
    );
    try {
      const file = join(download, "plugin.tgz");
      await writeFile(file, fetched.archive, { flag: "wx" });
      return await this.installTarball(
        file,
        fetched.sha256,
        signal,
        onOutput,
        fetched.package,
      );
    } finally {
      await rm(download, { recursive: true, force: true });
    }
  }

  async installTarball(
    file: string,
    sha256: string,
    signal: AbortSignal,
    onOutput?: (text: string) => void,
    expected?: { name: string; version: string; yomni: { id: string } },
    approvedBuilds: readonly string[] = [],
    options: { offline?: boolean; network?: PluginPnpmNetwork } = {},
  ) {
    signal.throwIfAborted();
    await mkdir(this.root, { recursive: true });
    const root = await realpath(this.root);
    const staging = await mkdtemp(join(root, ".prepare-"));
    let key: string | undefined;
    let acquired = false;
    let createdDestination: string | undefined;
    let complete = false;
    try {
      const source = join(staging, "source.tgz");
      await cp(file, source);
      const inspected = await inspectNpmTarball(
        source,
        sha256,
        join(staging, "inspection"),
      );
      if (
        expected &&
        (inspected.package.name !== expected.name ||
          inspected.package.version !== expected.version ||
          inspected.package.yomni.id !== expected.yomni.id)
      )
        throw new Error(
          "Downloaded npm metadata differs from archive identity",
        );
      key = inspected.package.yomni.id;
      if (this.busy.has(key))
        throw new Error("Plugin installation already in progress");
      this.busy.add(key);
      acquired = true;
      const workspace = join(staging, "installation");
      const plan = planPluginInstallWorkspace(inspected.package, this.registry);
      // The locally verified npm archive is the only file dependency admitted here.
      const wrapper = JSON.parse(plan.packageJson);
      wrapper.dependencies[inspected.package.name] =
        "file:./sources/plugin.tgz";
      await createPluginInstallWorkspace(workspace, {
        ...plan,
        packageJson: JSON.stringify(wrapper, null, 2) + "\n",
      });
      await mkdir(join(workspace, "sources"));
      await cp(source, join(workspace, "sources/plugin.tgz"));
      const configDirectory = join(staging, "config");
      await mkdir(configDirectory);
      await writeFile(join(configDirectory, "empty.npmrc"), "");
      const run = (mode: "resolve" | "install") =>
        runPluginPnpm({
          directory: workspace,
          store: join(root, "cache"),
          configDirectory,
          mode,
          signal,
          ...(options.offline !== undefined
            ? { offline: options.offline }
            : {}),
          ...(options.network ? { network: options.network } : {}),
          ...(onOutput ? { onOutput } : {}),
        });
      await run("resolve");
      const lockText = await readFile(
        join(workspace, "pnpm-lock.yaml"),
        "utf8",
      );
      const lock = parse(lockText) as {
        packages?: Record<
          string,
          { resolution?: { integrity?: string; tarball?: string } }
        >;
      };
      for (const [name, entry] of Object.entries(lock.packages ?? {})) {
        if (name.endsWith("@file:sources/plugin.tgz")) continue;
        if (
          /(?:@|^)(?:git|github|gitlab|bitbucket|file|link|workspace|https?):/.test(
            name,
          ) ||
          !entry.resolution?.integrity
        )
          throw new Error("Unapproved plugin dependency source");
        if (entry.resolution.tarball)
          throw new Error("Unapproved plugin dependency tarball");
      }
      await run("install");
      signal.throwIfAborted();
      const installed = await inspectPluginPackage(
        join(workspace, "node_modules", inspected.package.name),
      );
      if (
        installed.package.yomni.id !== key ||
        installed.package.version !== inspected.package.version ||
        installed.package.name !== inspected.package.name
      )
        throw new Error("Installed plugin identity mismatch");
      let layout = await scanInstallationLayout(workspace, signal);
      const dependencyLinks = new Map(
        layout.links.map((link) => [link.path, link.target]),
      );
      const optionalTargets = new Set<string>();
      const blockedScripts: string[] = [];
      for (const path of layout.files)
        if (
          path.startsWith("node_modules/") &&
          path.endsWith("/package.json")
        ) {
          const metadata = JSON.parse(
            await readFile(join(workspace, path), "utf8"),
          );
          if (typeof metadata.name === "string") {
            const packageDirectory = dirname(path);
            const modulesDirectory = metadata.name.startsWith("@")
              ? dirname(dirname(packageDirectory))
              : dirname(packageDirectory);
            for (const name of Object.keys(
              metadata.optionalDependencies ?? {},
            )) {
              for (const directory of [
                modulesDirectory,
                join(packageDirectory, "node_modules"),
              ]) {
                const target = dependencyLinks.get(
                  join(directory, name).replaceAll("\\", "/"),
                );
                if (target) optionalTargets.add(target);
              }
            }
          }
          if (
            // Registry/npm tarballs already contain prepare output. prepare is
            // a source/pack hook, not a dependency-install hook for these sources.
            ["preinstall", "install", "postinstall"].some(
              (name) => metadata.scripts?.[name],
            )
          )
            blockedScripts.push(`${metadata.name}@${metadata.version}`);
        }
      if (approvedBuilds.length) {
        if (approvedBuilds.some((name) => !blockedScripts.includes(name)))
          throw new Error("Dependency build approval is stale");
        // pnpm requires an exact dep-path rule for the local source tarball;
        // a package-name rule intentionally does not authorize file dependencies.
        const names = [
          ...new Set(
            approvedBuilds.map((value) => {
              if (
                value !==
                `${installed.package.name}@${installed.package.version}`
              )
                return value;
              const key = `${installed.package.name}@file:sources/plugin.tgz`;
              if (!Object.hasOwn(lock.packages ?? {}, key))
                throw new Error("Plugin source lock changed");
              return key;
            }),
          ),
        ];
        const policyFile = join(workspace, "pnpm-workspace.yaml");
        const policy = parse(await readFile(policyFile, "utf8"));
        await writeFile(
          policyFile,
          stringify({
            ...policy,
            ignoreScripts: false,
            allowBuilds: Object.fromEntries(names.map((name) => [name, true])),
          }),
        );
        await runPluginPnpm({
          directory: workspace,
          store: join(root, "cache"),
          configDirectory,
          mode: "rebuild",
          builds: names,
          signal,
          ...(options.offline !== undefined
            ? { offline: options.offline }
            : {}),
          ...(options.network ? { network: options.network } : {}),
          ...(onOutput ? { onOutput } : {}),
        });
        await removeFailedOptionalLinks(
          workspace,
          layout.links,
          optionalTargets,
        );
        for (let index = blockedScripts.length - 1; index >= 0; index--)
          if (approvedBuilds.includes(blockedScripts[index]!))
            blockedScripts.splice(index, 1);
      }
      // These describe the mutable preparation workspace (absolute staging/store
      // paths and timestamps), not Node resolution. Sealed generations are never
      // incrementally reinstalled; the root lock is the sole dependency lock.
      for (const metadata of [
        "node_modules/.modules.yaml",
        "node_modules/.pnpm-workspace-state-v1.json",
        "node_modules/.pnpm/lock.yaml",
      ]) {
        const file = join(workspace, metadata);
        const info = await lstat(file).catch((error) => {
          if (error.code !== "ENOENT") throw error;
        });
        if (info) {
          if (!info.isFile() || info.isSymbolicLink())
            throw new Error("Invalid pnpm preparation metadata");
          await rm(file);
        }
      }
      layout = await scanInstallationLayout(workspace, signal);
      const receipt: PluginInstallationReceipt = {
        format: 3,
        id: key,
        packageName: installed.package.name,
        version: installed.package.version,
        npmSha256: sha256,
        pnpm: PLUGIN_PNPM_VERSION,
        platform: process.platform,
        arch: process.arch,
        modules: process.versions.modules,
        links: layout.links,
        manifest: installed.manifest,
        lockSha256: packageDigest(lockText),
        blockedScripts: [...new Set(blockedScripts)].sort(),
      };
      const receiptText = JSON.stringify(receipt, null, 2) + "\n";
      await writeFile(join(workspace, "receipt.json"), receiptText, {
        flag: "wx",
      });
      await rm(join(workspace, ".npmrc"));
      signal.throwIfAborted();
      const generation = packageDigest(receiptText);
      const destination = join(root, generation);
      const existing = await lstat(destination).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (existing) {
        if (
          !existing.isDirectory() ||
          existing.isSymbolicLink() ||
          (await readFile(join(destination, "receipt.json"), "utf8")) !==
            receiptText
        )
          throw new Error("Existing plugin installation content changed");
        complete = true;
        return {
          directory: destination,
          generation,
          receipt,
          ready: !receipt.blockedScripts.length,
        };
      }
      await removeInstallationLinks(workspace, layout.links);
      await rename(workspace, destination);
      createdDestination = destination;
      await restoreInstallationLinks(destination, layout.links);
      signal.throwIfAborted();
      complete = true;
      return {
        directory: destination,
        generation,
        receipt,
        ready: !receipt.blockedScripts.length,
      };
    } finally {
      if (key && acquired) this.busy.delete(key);
      if (createdDestination && !complete) {
        if (!/^[a-f0-9]{64}$/.test(relative(root, createdDestination)))
          throw new Error("Unsafe failed installation cleanup");
        await rm(createdDestination, { recursive: true, force: true });
      }
      const inside = relative(resolve(root), resolve(staging));
      if (!inside || inside.startsWith("..") || isAbsolute(inside))
        throw new Error("Unsafe installation cleanup");
      await rm(staging, { recursive: true, force: true });
    }
  }
}
