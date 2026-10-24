import { linkDevelopmentDependencies } from "../packages/plugin-build/src/development-dependencies.mjs";
import { readPluginDescription } from "../packages/plugin-build/dist/package-description.mjs";
import { pluginSourceDirectory } from "../packages/plugin-build/src/plugin-source-directory.mjs";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { existsSync, watch, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import {
  cachedPluginBuild,
  pluginBuildFingerprint,
  pluginBuildOutputs,
  readPluginBuildCache,
  writePluginBuildCache,
} from "./plugin-build-cache.mjs";
import {
  parseDevUserDirectory,
  prepareDevUserDirectory,
} from "./dev-user-directory.mjs";

export function resolvePlugin(plugin, host) {
  const directory = existsSync(join(resolve(plugin), "package.json"))
    ? resolve(plugin)
    : pluginSourceDirectory(
        process.env.PAL_PLUGIN_SOURCES_DIR || join(host, "plugins"),
        plugin,
      );
  if (!existsSync(join(directory, "package.json")))
    throw new Error(`Plugin not found: ${plugin}. Expected ${directory}`);
  return directory;
}

export function developmentComposition(config, id) {
  const result = structuredClone(config);
  result.profiles.default.plugins[id] = {
    ...result.profiles.default.plugins[id],
    enabled: true,
  };
  return result;
}

export async function resolveAllDevelopmentPlugins(host) {
  const root = process.env.PAL_PLUGIN_SOURCES_DIR || join(host, "plugins");
  const entries = await readdir(root, { withFileTypes: true });
  const plugins = [];
  const ids = new Set();
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const directory = join(root, entry.name);
    if (!existsSync(join(directory, "package.json"))) continue;
    const metadata = JSON.parse(
      await readFile(join(directory, "package.json"), "utf8"),
    );
    if (!metadata.pal) continue;
    const { manifest } = await readPluginDescription(directory);
    if (!manifest.id || ids.has(manifest.id))
      throw new Error(`Missing or duplicate plugin ID in ${directory}`);
    ids.add(manifest.id);
    plugins.push({ directory, id: manifest.id });
  }
  if (!plugins.length) throw new Error(`No local plugins found in ${root}`);
  return plugins;
}

export function isPluginSourceChange(file) {
  return Boolean(
    file &&
      !file.endsWith(".tsbuildinfo") &&
      !file
        .split(/[\\/]/)
        .some((part) =>
          [
            ".git",
            "node_modules",
            "dist",
            "release",
            ".test-cache",
            "artifacts",
            ".cache",
          ].includes(part),
        ),
  );
}

export async function runPluginTasks(items, task, concurrency = 4) {
  let next = 0;
  let failure;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (!failure && next < items.length) {
        const item = items[next++];
        try {
          await task(item);
        } catch (error) {
          failure ??= error;
        }
      }
    }),
  );
  if (failure) throw failure;
}

export function parsePluginConcurrency(
  args,
  npmConcurrency = process.env.npm_config_concurrency,
) {
  const forwarded = [];
  let value;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg !== "--concurrency" && !arg.startsWith("--concurrency=")) {
      forwarded.push(arg);
      continue;
    }
    if (value !== undefined)
      throw new Error("--concurrency can only be specified once");
    value = arg === "--concurrency" ? args[++index] : arg.slice(14);
  }
  if (value === undefined && npmConcurrency) {
    value = npmConcurrency === "true" ? forwarded.shift() : npmConcurrency;
  }
  if (value !== undefined && (!/^[1-9]\d*$/.test(value) || Number(value) > 64))
    throw new Error("--concurrency requires an integer from 1 to 64");
  return {
    args: forwarded,
    concurrency: value === undefined ? 4 : Number(value),
  };
}

export async function startPluginDev(
  plugin,
  workspace,
  { args = [], dryRun = false } = {},
) {
  const { args: forwarded, userDir } = parseDevUserDirectory(args);
  const parsedConcurrency = parsePluginConcurrency(forwarded);
  args = parsedConcurrency.args;
  const concurrency = parsedConcurrency.concurrency;
  const startupStarted = performance.now();
  const host = resolve(workspace);
  const all = plugin === "all";
  const selected = all
    ? await resolveAllDevelopmentPlugins(host)
    : [{ directory: resolvePlugin(plugin, host) }];
  if (!all)
    selected[0].id = JSON.parse(
      await readFile(join(selected[0].directory, "package.json"), "utf8"),
    ).pal.id;
  if (
    args.includes("--plugins-dir") ||
    args.some((arg) => arg.startsWith("--plugins-dir="))
  )
    throw new Error("--plugin cannot be combined with --plugins-dir");
  if (dryRun) {
    const result = all ? { host, plugins: selected } : { host, ...selected[0] };
    return {
      ...result,
      ...(userDir === undefined ? {} : { userDir }),
      ...(concurrency === 4 ? {} : { concurrency }),
    };
  }
  const npm = process.env.npm_execpath;
  if (!npm || !existsSync(npm)) throw new Error("Start through npm run dev");
  const app = join(host, "apps/desktop");
  if (!existsSync(join(host, "node_modules")))
    throw new Error(`Run npm run setup in ${host} first`);
  const activeProcesses = new Set();
  const changedLockfiles = new Map();
  let interrupted = false;
  const killTree = (processToStop) =>
    new Promise((done) => {
      if (
        !processToStop.pid ||
        processToStop.exitCode !== null ||
        processToStop.signalCode !== null
      )
        return done();
      if (process.platform !== "win32") {
        try {
          process.kill(-processToStop.pid, "SIGTERM");
        } catch {
          processToStop.kill("SIGTERM");
        }
        return done();
      }
      const killer = spawn(
        "taskkill",
        ["/pid", String(processToStop.pid), "/t", "/f"],
        {
          windowsHide: true,
          stdio: "ignore",
        },
      );
      killer.once("error", done);
      killer.once("exit", done);
    });
  const interrupt = () => {
    if (interrupted) return process.exit(130);
    interrupted = true;
    process.exitCode = 130;
    console.log("\n[plugins] stopping active processes...");
    void Promise.all([...activeProcesses].map(killTree)).finally(() => {
      for (const [lockfile, original] of changedLockfiles)
        writeFileSync(lockfile, original);
      process.exit(130);
    });
  };
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  const run = (cwd, parameters, env = process.env) =>
    new Promise((done, fail) => {
      // The signal handler owns shutdown and exits after all process trees stop.
      if (interrupted) return;
      const child = spawn(process.execPath, [npm, ...parameters], {
        cwd,
        env,
        stdio: "inherit",
        windowsHide: true,
        detached: process.platform !== "win32",
      });
      activeProcesses.add(child);
      child.once("error", (error) => {
        activeProcesses.delete(child);
        if (!interrupted) fail(error);
      });
      child.once("exit", (code) => {
        activeProcesses.delete(child);
        if (interrupted) return;
        return code === 0
          ? done()
          : fail(new Error(`npm ${parameters.join(" ")} exited ${code}`));
      });
    });
  const runLoggedTasks = (phase, items, task) => {
    const limit = Math.min(concurrency, items.length);
    let active = 0;
    let completed = 0;
    console.log(
      `[plugins:${phase}] ${items.length} plugin(s), up to ${limit} parallel`,
    );
    return runPluginTasks(
      items,
      async (item) => {
        const name = item.id;
        const started = Date.now();
        console.log(
          `[plugins:${phase}] start ${name} (active ${++active}/${limit})`,
        );
        try {
          await task(item);
          console.log(
            `[plugins:${phase}] done ${name} (${++completed}/${items.length}, ${((Date.now() - started) / 1000).toFixed(1)}s)`,
          );
        } catch (error) {
          console.error(`[plugins:${phase}] failed ${name}: ${error.message}`);
          throw error;
        } finally {
          active--;
        }
      },
      concurrency,
    );
  };
  // Refresh development tools in the host; published vendor SDKs remain untouched.
  console.log("[plugins:prepare] preparing UI and development tools");
  await run(host, ["run", "dev:prepare"]);
  try {
    const missingDependencies = (
      await Promise.all(
        selected.map(async (item) => {
          if (
            resolve(item.directory).startsWith(join(host, "plugins") + "/") ||
            resolve(item.directory).startsWith(join(host, "plugins") + "\\") ||
            existsSync(join(item.directory, "node_modules"))
          )
            return null;
          const manifest = JSON.parse(
            await readFile(join(item.directory, "package.json"), "utf8"),
          );
          return [
            "dependencies",
            "devDependencies",
            "optionalDependencies",
            "peerDependencies",
          ].some((key) => Object.keys(manifest[key] ?? {}).length)
            ? item
            : null;
        }),
      )
    ).filter(Boolean);
    if (missingDependencies.length)
      await runLoggedTasks(
        "install",
        missingDependencies,
        async ({ directory }) => {
          const lockfile = join(directory, "package-lock.json");
          const original = await readFile(lockfile, "utf8");
          const official = original.replaceAll(
            "https://registry.npmmirror.com/",
            "https://registry.npmjs.org/",
          );
          try {
            if (official !== original) {
              changedLockfiles.set(lockfile, original);
              await writeFile(lockfile, official);
            }
            await run(directory, ["ci", "--no-audit", "--no-fund"], {
              ...process.env,
              npm_config_registry: "https://registry.npmjs.org/",
            });
          } finally {
            if (official !== original) {
              await writeFile(lockfile, original);
              changedLockfiles.delete(lockfile);
            }
          }
        },
      );
    else console.log("[plugins:install] no installation needed");
  } finally {
    for (const [lockfile, original] of changedLockfiles)
      await writeFile(lockfile, original);
    changedLockfiles.clear();
  }
  const { parse, stringify } = createRequire(import.meta.url)("yaml");
  const config = selected.reduce(
    (current, item) =>
      developmentComposition(current, item.id, { selectAgent: !all }),
    parse(await readFile(join(app, "config/default.yml"), "utf8")),
  );
  const { prepareBundledPlugins, bundledSkillCatalog } = await import(
    "./bundled-plugins.mjs"
  );
  const internal = await prepareBundledPlugins();
  const { corePluginDirectories } = await import(
    new URL(
      "../apps/desktop/tools/distribution/core-selection.mjs",
      import.meta.url,
    )
  );
  const names = await corePluginDirectories(
    join(app, "config/default.yml"),
    internal,
    (await bundledSkillCatalog()).map((skill) => skill.id),
  );
  const replacing = new Set(selected.map((item) => item.id));
  const core = [];
  for (const name of names) {
    const source = join(internal, name);
    const bundled = JSON.parse(
      await readFile(join(source, "package.json"), "utf8"),
    );
    if (!replacing.has(bundled.pal.id)) core.push(source);
  }
  const profiles = join(app, "artifacts/plugin-dev");
  await mkdir(profiles, { recursive: true });
  const buildCacheFile = join(profiles, "build-cache.json");
  const buildCache = await readPluginBuildCache(buildCacheFile);
  const session = await mkdtemp(join(profiles, "session-"));
  const dataDir = prepareDevUserDirectory(userDir, {
    fallback: process.env.PAL_DATA_DIR
      ? resolve(process.env.PAL_DATA_DIR)
      : join(homedir(), ".pal"),
    freshRoot: join(app, "artifacts", "test-profiles"),
  });
  const plugins = join(session, "plugins");
  await mkdir(plugins);
  const copy = (source, target) =>
    cp(source, target, {
      recursive: true,
      filter: (path) =>
        ![".git", "node_modules", "src", "tests", "vendor", "tools"].includes(
          basename(path),
        ),
    });
  await runPluginTasks(
    core,
    (source) =>
      symlink(
        source,
        join(plugins, basename(source)),
        process.platform === "win32" ? "junction" : "dir",
      ),
    concurrency,
  );
  const configFile = join(session, "default.yml");
  await writeFile(configFile, stringify(config));
  const targets = selected.map((item) => ({
    ...item,
    target: join(plugins, basename(item.directory)),
  }));
  const revisions = new Map(targets.map((item) => [item, 0]));
  const dirty = new Map(targets.map((item) => [item, 0]));
  const env = {
    ...process.env,
    PAL_DATA_DIR: dataDir,
    PAL_DEFAULT_CONFIG: configFile,
    PAL_TRUSTED_CORE_PLUGINS_DIR: plugins,
  };
  let child,
    stopping = false,
    startupReported = false,
    timer,
    busy = false,
    pending = false,
    sharedDirty = false;
  const stop = async () => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const current = child;
    const closed = new Promise((done) => current.once("exit", done));
    await killTree(current);
    await closed;
  };
  const rebuild = async () => {
    if (busy) {
      pending = true;
      return;
    }
    busy = true;
    try {
      if (sharedDirty) {
        sharedDirty = false;
        await run(host, ["run", "dev:prepare"]);
      }
      const changes = [...dirty];
      const status = new Map();
      await runPluginTasks(
        changes,
        async ([item]) => {
          const fingerprint = await pluginBuildFingerprint(item.directory, [
            join(host, "package-lock.json"),
            join(app, "artifacts/dev-asset-state.json"),
          ]);
          const outputs = buildCache.plugins[resolve(item.directory)]
            ? await pluginBuildOutputs(item.directory)
            : null;
          status.set(item, {
            fingerprint,
            cached: cachedPluginBuild(
              item.directory,
              fingerprint,
              outputs,
              buildCache,
            ),
          });
        },
        concurrency,
      );
      const toBuild = changes
        .map(([item]) => item)
        .filter((item) => !status.get(item).cached);
      console.log(
        `[plugins:build] ${changes.length - toBuild.length}/${changes.length} unchanged; ${toBuild.length} to build`,
      );
      let cacheChanged = false;
      try {
        if (toBuild.length)
          await runLoggedTasks("build", toBuild, async (item) => {
            await run(item.directory, ["run", "build"]);
            const outputs = await pluginBuildOutputs(item.directory);
            if (!outputs)
              throw new Error(`Plugin build output is incomplete: ${item.id}`);
            buildCache.plugins[resolve(item.directory)] = {
              fingerprint: status.get(item).fingerprint,
              outputs,
            };
            cacheChanged = true;
          });
      } finally {
        if (cacheChanged)
          await writePluginBuildCache(buildCacheFile, buildCache);
      }
      await stop();
      if (stopping) return;
      await runPluginTasks(
        changes,
        async ([item, revision]) => {
          // Targets are direct children of the freshly created session plugin directory.
          if (dirname(resolve(item.target)) !== resolve(plugins))
            throw new Error("Invalid development target");
          await rm(item.target, { recursive: true, force: true });
          await copy(item.directory, item.target);
          await linkDevelopmentDependencies(
            item.directory,
            host,
            join(item.target, "node_modules"),
          );
          if (dirty.get(item) === revision) dirty.delete(item);
        },
        concurrency,
      );
      if (!startupReported) {
        startupReported = true;
        console.log(
          `[plugins:ready] total preparation ${((performance.now() - startupStarted) / 1000).toFixed(1)}s (${selected.length} plugins, concurrency ${concurrency})`,
        );
      }
      console.log(
        `Plugin development: ${selected.map((item) => item.id).join(", ")}\nProfile: ${session}\nPAL data: ${dataDir}`,
      );
      child = spawn(
        process.execPath,
        [
          npm,
          "--ignore-scripts",
          "run",
          "dev",
          "--",
          "--plugins-dir",
          plugins,
          ...args,
        ],
        {
          cwd: app,
          env,
          stdio: "inherit",
          windowsHide: true,
          detached: process.platform !== "win32",
        },
      );
      activeProcesses.add(child);
      child.on("error", (error) => console.error(error));
      child.on("exit", (code) => {
        activeProcesses.delete(child);
        if (!stopping && !busy && code)
          console.error(
            `Development host exited ${code}; save a source file to retry.`,
          );
      });
    } finally {
      busy = false;
      if (pending && !stopping) {
        pending = false;
        schedule();
      }
    }
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(
      () => rebuild().catch((error) => console.error(error.message)),
      400,
    );
  };
  await rebuild();
  const watchers = targets.map((item) =>
    watch(item.directory, { recursive: true }, (_event, file) => {
      if (!isPluginSourceChange(file)) return;
      const revision = revisions.get(item) + 1;
      revisions.set(item, revision);
      dirty.set(item, revision);
      schedule();
    }),
  );
  const sharedChanged = (_event, file) => {
    if (!isPluginSourceChange(file)) return;
    sharedDirty = true;
    for (const item of targets) {
      const revision = revisions.get(item) + 1;
      revisions.set(item, revision);
      dirty.set(item, revision);
    }
    schedule();
  };
  for (const name of [
    "contracts",
    "plugin-sdk",
    "plugin-build",
    "plugin-host",
    "ui",
  ])
    watchers.push(
      watch(join(host, "packages", name), { recursive: true }, sharedChanged),
    );
  watchers.push(watch(join(host, "package-lock.json"), sharedChanged));
  await new Promise((done) => {
    const close = async () => {
      if (stopping) return;
      stopping = true;
      for (const watcher of watchers) watcher.close();
      clearTimeout(timer);
      await stop();
      done();
    };
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
    process.once("SIGINT", close);
    process.once("SIGTERM", close);
  });
}
