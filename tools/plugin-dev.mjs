import { spawn } from "node:child_process";
import { existsSync, watch, writeFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

export function resolvePlugin(plugin, host) {
  const name = plugin.replace(/^modera\./, "").replace(/^plugin-/, "");
  const candidates = [
    resolve(plugin),
    join(dirname(host), "plugins", `plugin-${name}`),
  ];
  const directory = candidates.find((path) =>
    existsSync(join(path, "plugin.json")),
  );
  if (!directory)
    throw new Error(`Plugin not found: ${plugin}. Expected ${candidates[1]}`);
  return directory;
}

export function developmentComposition(config, id) {
  const result = structuredClone(config);
  if (id === "modera.filesystem")
    delete result.profiles.default.plugins["modera.workspace"];
  result.profiles.default.plugins[id] = {
    ...result.profiles.default.plugins[id],
    enabled: true,
  };
  if (id === "modera.pi-agent") {
    const profile = result.profiles.default;
    profile.services ??= {};
    profile.services.host ??= {};
    profile.services.host.agent = {
      provider: id,
      service: "modera.pi-agent.runtime",
    };
  }
  return result;
}

export async function startPluginDev(
  plugin,
  workspace,
  { args = [], dryRun = false } = {},
) {
  const host = resolve(workspace);
  const directory = resolvePlugin(plugin, host);
  const manifest = JSON.parse(
    await readFile(join(directory, "plugin.json"), "utf8"),
  );
  if (args.includes("--plugins-dir"))
    throw new Error("--plugin cannot be combined with --plugins-dir");
  if (dryRun) return { host, directory, id: manifest.id };
  const npm = process.env.npm_execpath;
  if (!npm || !existsSync(npm)) throw new Error("Start through npm run dev");
  const app = join(host, "modera-app");
  if (!existsSync(join(app, "node_modules")))
    throw new Error(`Run npm run setup in ${host} first`);
  const run = (cwd, parameters, env = process.env) =>
    new Promise((done, fail) => {
      const child = spawn(process.execPath, [npm, ...parameters], {
        cwd,
        env,
        stdio: "inherit",
        windowsHide: true,
      });
      child.once("error", fail);
      child.once("exit", (code) =>
        code === 0
          ? done()
          : fail(new Error(`npm ${parameters.join(" ")} exited ${code}`)),
      );
    });
  // Refresh development tools in the host; published vendor SDKs remain untouched.
  await run(app, ["run", "build:devkit"]);
  if (!existsSync(join(directory, "node_modules"))) {
    const lockfile = join(directory, "package-lock.json");
    const original = await readFile(lockfile, "utf8");
    const official = original.replaceAll(
      "https://registry.npmmirror.com/",
      "https://registry.npmjs.org/",
    );
    const restoreOnSignal = () => {
      if (official !== original) writeFileSync(lockfile, original);
      process.exit(130);
    };
    process.once("SIGINT", restoreOnSignal);
    process.once("SIGTERM", restoreOnSignal);
    try {
      if (official !== original) await writeFile(lockfile, official);
      await run(directory, ["ci", "--no-audit", "--no-fund"], {
        ...process.env,
        npm_config_registry: "https://registry.npmjs.org/",
      });
    } finally {
      if (official !== original) await writeFile(lockfile, original);
      process.removeListener("SIGINT", restoreOnSignal);
      process.removeListener("SIGTERM", restoreOnSignal);
    }
  }
  const { parse, stringify } = await import(
    new URL("../modera-app/node_modules/yaml/dist/index.js", import.meta.url)
  );
  const config = developmentComposition(
    parse(await readFile(join(app, "core/config/default.yml"), "utf8")),
    manifest.id,
  );
  const { prepareBundledPlugins } = await import("./bundled-plugins.mjs");
  const internal = await prepareBundledPlugins();
  const { corePluginDirectories } = await import(
    new URL(
      "../modera-app/core/tools/distribution/core-selection.mjs",
      import.meta.url,
    )
  );
  const names = await corePluginDirectories(
    join(app, "core/config/default.yml"),
    internal,
    ["modera.find-skills"],
  );
  const replacing = new Set([
    manifest.id,
    ...(manifest.id === "modera.filesystem" ? ["modera.workspace"] : []),
  ]);
  const core = [];
  for (const name of names) {
    const source = join(internal, name);
    const bundled = JSON.parse(
      await readFile(join(source, "plugin.json"), "utf8"),
    );
    if (!replacing.has(bundled.id)) core.push(source);
  }
  const profiles = join(app, "artifacts/plugin-dev");
  await mkdir(profiles, { recursive: true });
  const session = await mkdtemp(join(profiles, "session-"));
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
  for (const source of core)
    await copy(source, join(plugins, basename(source)));
  const configFile = join(session, "default.yml");
  await writeFile(configFile, stringify(config));
  const target = join(plugins, basename(directory));
  const env = {
    ...process.env,
    MODERA_DATA_DIR: join(session, "data"),
    MODERA_DEFAULT_CONFIG: configFile,
    MODERA_TRUSTED_CORE_PLUGINS_DIR: plugins,
  };
  let child,
    stopping = false,
    timer,
    busy = false,
    pending = false;
  const stop = async () => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const current = child;
    const closed = new Promise((done) => current.once("exit", done));
    if (process.platform === "win32") {
      await new Promise((done) => {
        const killer = spawn(
          "taskkill",
          ["/pid", String(current.pid), "/t", "/f"],
          { windowsHide: true, stdio: "ignore" },
        );
        killer.once("error", done);
        killer.once("exit", done);
      });
    } else current.kill("SIGTERM");
    await closed;
  };
  const rebuild = async () => {
    if (busy) {
      pending = true;
      return;
    }
    busy = true;
    try {
      await run(directory, ["run", "build"]);
      await stop();
      await rm(target, { recursive: true, force: true });
      await copy(directory, target);
      if (stopping) return;
      console.log(
        `Plugin development: ${manifest.id}\nSource: ${directory}\nProfile: ${session}`,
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
        { cwd: app, env, stdio: "inherit", windowsHide: true },
      );
      child.on("error", (error) => console.error(error));
      child.on("exit", (code) => {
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
  const watcher = watch(directory, { recursive: true }, (_event, file) => {
    if (
      !file ||
      file
        .split(/[\\/]/)
        .some((part) =>
          [".git", "node_modules", "dist", "release", "vendor"].includes(part),
        )
    )
      return;
    schedule();
  });
  await new Promise((done) => {
    const close = async () => {
      if (stopping) return;
      stopping = true;
      watcher.close();
      clearTimeout(timer);
      await stop();
      done();
    };
    process.once("SIGINT", close);
    process.once("SIGTERM", close);
  });
}
