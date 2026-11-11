import { linkDevelopmentDependencies } from "../packages/plugin-build/src/development-dependencies.mjs";
import { pluginSourceDirectory } from "../packages/plugin-build/src/plugin-source-directory.mjs";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve, relative, sep } from "node:path";
import { cachedDevelopmentBuild } from "./shared-plugin-cache.mjs";
import {
  parseDevUserDirectory,
  prepareDevUserDirectory,
} from "./dev-user-directory.mjs";

/** Exclude development roots while preserving nested runtime assets with the same names. */
export async function copyDevelopmentPlugin(source, target) {
  const excluded = new Set([
    ".git",
    "node_modules",
    "src",
    "tests",
    "vendor",
    "tools",
  ]);
  await cp(source, target, {
    recursive: true,
    filter: (path) => {
      const inside = relative(source, path);
      return !inside || !excluded.has(inside.split(sep)[0]);
    },
  });
}

export function resolvePlugin(plugin, host) {
  const directory = existsSync(join(resolve(plugin), "package.json"))
    ? resolve(plugin)
    : pluginSourceDirectory(
        (process.env.YOMNI_PLUGIN_SOURCES_DIR ??
          process.env.PAL_PLUGIN_SOURCES_DIR) ||
          join(host, "plugins"),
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
  const root =
    (process.env.YOMNI_PLUGIN_SOURCES_DIR ??
      process.env.PAL_PLUGIN_SOURCES_DIR) ||
    join(host, "plugins");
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
    const manifest = { id: metadata.pal.id };
    if (!manifest.id || ids.has(manifest.id))
      throw new Error(`Missing or duplicate plugin ID in ${directory}`);
    ids.add(manifest.id);
    plugins.push({ directory, id: manifest.id });
  }
  if (!plugins.length) throw new Error(`No local plugins found in ${root}`);
  return plugins;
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
  { args = [], dryRun = false, defaultsOnly = false } = {},
) {
  const { args: forwarded, userDir } = parseDevUserDirectory(args);
  const parsedConcurrency = parsePluginConcurrency(forwarded);
  args = parsedConcurrency.args;
  const prepareOnly = args.includes("--prepare-only");
  args = args.filter((arg) => arg !== "--prepare-only");
  const concurrency = parsedConcurrency.concurrency;
  const startupStarted = performance.now();
  const host = resolve(workspace);
  const all = plugin === "all";
  let selected = all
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
  const config = (defaultsOnly ? [] : selected).reduce(
    (current, item) =>
      developmentComposition(current, item.id, { selectAgent: !all }),
    parse(await readFile(join(app, "config/default.yml"), "utf8")),
  );
  const { bundledSkillCatalog } = await import("./bundled-plugins.mjs");
  const { corePluginDirectories } = await import(
    "../apps/desktop/tools/distribution/core-selection.mjs"
  );
  const internal = join(host, "plugins");
  const names = await corePluginDirectories(
    join(app, "config/default.yml"),
    internal,
    (await bundledSkillCatalog()).map((skill) => skill.id),
  );
  if (defaultsOnly)
    selected = selected.filter((item) =>
      names.includes(basename(item.directory)),
    );
  const replacing = new Set(selected.map((item) => item.id));
  for (const name of names) {
    const directory = join(internal, name);
    const metadata = JSON.parse(
      await readFile(join(directory, "package.json"), "utf8"),
    );
    if (!replacing.has(metadata.pal.id))
      selected.push({ directory, id: metadata.pal.id });
  }
  const profiles = join(app, "artifacts/plugin-dev");
  await mkdir(profiles, { recursive: true });
  const session = await mkdtemp(join(profiles, "session-"));
  const dataDir = prepareDevUserDirectory(userDir, {
    fallback:
      (process.env.YOMNI_DATA_DIR ?? process.env.PAL_DATA_DIR)
        ? resolve(process.env.YOMNI_DATA_DIR ?? process.env.PAL_DATA_DIR)
        : undefined,
    freshRoot: join(app, "artifacts", "test-profiles"),
  });
  const plugins = join(session, "plugins");
  await mkdir(plugins);
  const configFile = join(session, "default.yml");
  await writeFile(configFile, stringify(config));
  const targets = selected.map((item) => ({
    ...item,
    target: join(plugins, basename(item.directory)),
  }));
  const env = {
    ...process.env,
    YOMNI_DATA_DIR: dataDir,
    YOMNI_DEFAULT_CONFIG: configFile,
    YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  };
  try {
    await runLoggedTasks("build", targets, async (item) => {
      const result = await cachedDevelopmentBuild({
        directory: item.directory,
        workspace: host,
        build: () => run(item.directory, ["run", "build"]),
      });
      console.log(`[plugins:cache] ${item.id}: ${result}`);
    });
    await runPluginTasks(
      targets,
      async (item) => {
        // Targets belong to this newly created development session.
        if (dirname(resolve(item.target)) !== resolve(plugins))
          throw new Error("Invalid development target");
        await copyDevelopmentPlugin(item.directory, item.target);
        await linkDevelopmentDependencies(
          item.directory,
          host,
          join(item.target, "node_modules"),
        );
      },
      concurrency,
    );
    console.log(
      `[plugins:ready] total preparation ${((performance.now() - startupStarted) / 1000).toFixed(1)}s (${selected.length} plugins, concurrency ${concurrency})`,
    );
    console.log(
      `Plugin development: ${selected.map((item) => item.id).join(", ")}\nProfile: ${session}\nYomni data: ${dataDir}`,
    );
    if (prepareOnly) return { plugins, dataDir };
    console.log(
      "[plugins] Source watching disabled; restart npm run dev to apply plugin changes.",
    );
    await run(
      app,
      [
        "--ignore-scripts",
        "run",
        "dev",
        "--",
        "--plugins-dir",
        plugins,
        ...args,
      ],
      env,
    );
  } finally {
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
  }
}
