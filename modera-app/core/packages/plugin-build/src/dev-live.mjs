#!/usr/bin/env node
import { readPluginDescription } from "./package-description.mjs";
import { pluginSourceDirectory } from "./plugin-source-directory.mjs";
import {
  cp,
  readdir,
  mkdir,
  readFile,
  writeFile,
  rename,
  rm,
  symlink,
  lstat,
} from "node:fs/promises";
import { watch } from "node:fs";
import { join, resolve, basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";

export async function startPluginDev(directory, host) {
  directory = resolve(directory);
  host = resolve(host);
  const clientId = randomUUID();
  const state = join(directory, "node_modules/.modera-dev");
  await mkdir(state, { recursive: true });
  const lock = join(state, "sdk-links.json");
  const sdk = join(host, "modera-app/core/packages");
  const links = [];
  // Recover abandoned junctions before making a new session.
  let abandoned = [];
  try {
    const record = JSON.parse(await readFile(lock, "utf8"));
    if (
      !record ||
      Array.isArray(record) ||
      !Number.isSafeInteger(record.pid) ||
      record.pid < 1 ||
      !Array.isArray(record.links)
    )
      throw new Error("Invalid SDK recovery record");
    {
      let active = false;
      try {
        process.kill(record.pid, 0);
        active = true;
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
      if (active)
        throw new Error(
          "This plugin already has an active development session",
        );
      abandoned = record.links;
    }
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  async function restore(records) {
    for (const { target, backup } of records.slice().reverse()) {
      const name = basename(target);
      if (
        !["contracts", "plugin-sdk", "plugin-build"].includes(name) ||
        target !== join(directory, "node_modules/@modera", name) ||
        backup !== join(state, `backup-${name}`)
      )
        throw new Error("Invalid SDK recovery record");
      const info = await lstat(target).catch(() => undefined);
      if (info?.isSymbolicLink()) await rm(target, { force: true });
      else if (info) {
        if (await lstat(backup).catch(() => undefined))
          throw new Error(`SDK link was replaced; inspect ${target}`);
        continue;
      }
      await rename(backup, target).catch((e) => {
        if (e.code !== "ENOENT") throw e;
      });
    }
    await rm(lock, { force: true });
  }
  await restore(abandoned);
  for (const name of ["contracts", "plugin-sdk", "plugin-build"]) {
    const target = join(directory, "node_modules/@modera", name);
    const backup = join(state, `backup-${name}`);
    await mkdir(dirname(target), { recursive: true });
    links.push({ target, backup });
    await writeFile(lock, JSON.stringify({ pid: process.pid, links }));
    await rename(target, backup).catch((e) => {
      if (e.code !== "ENOENT") throw e;
    });
    await symlink(
      join(sdk, name),
      target,
      process.platform === "win32" ? "junction" : "dir",
    );
  }
  const excluded = new Set([
    "node_modules",
    ".git",
    "dist",
    "release",
    "vendor",
    ".modera-dev",
  ]);
  let descriptor,
    deployedSession,
    lastGood,
    busy = false,
    pending = false,
    stopped = false;
  const watchers = [];
  async function request(route, body) {
    descriptor = JSON.parse(
      await readFile(
        join(host, "modera-app/artifacts/dev-bridge/session.json"),
        "utf8",
      ),
    );
    const response = await fetch(descriptor.url + route, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${descriptor.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ clientId, ...body }),
      signal: AbortSignal.timeout(120000),
    });
    const value = await response.json();
    if (!response.ok) throw new Error(value.error);
  }
  const dependencyWatchers = new Map();
  let previousInput;
  async function removeSnapshot(path) {
    if (
      dirname(resolve(path)) !== state ||
      !/^(build|deploy)-[a-f0-9-]+$/.test(basename(path))
    )
      throw new Error("Invalid development snapshot path");
    await rm(path, { recursive: true, force: true });
  }
  async function build() {
    if (busy) {
      pending = true;
      return;
    }
    busy = true;
    const staged = [];
    try {
      const current = JSON.parse(
        await readFile(
          join(host, "modera-app/artifacts/dev-bridge/session.json"),
          "utf8",
        ),
      );
      const status = await fetch(current.url + "/status", {
        headers: { Authorization: `Bearer ${current.token}` },
        signal: AbortSignal.timeout(5000),
      }).then((r) => r.json());
      deployedSession = current.sessionId;
      sdkStamp = await readFile(
        join(host, "modera-app/artifacts/devkit-state.json"),
        "utf8",
      );
      const directories = [],
        visited = new Set(),
        visiting = new Set();
      async function collect(source) {
        const { manifest } = await readPluginDescription(source);
        if (visiting.has(manifest.id))
          throw new Error(`Circular plugin dependency: ${manifest.id}`);
        if (visited.has(manifest.id)) return;
        visiting.add(manifest.id);
        for (const dep of manifest.dependencies ?? []) {
          if (dep.optional) continue;
          const installed = status.plugins.find(
            (p) =>
              p.id === dep.id &&
              p.version === dep.version &&
              p.state === "active",
          );
          if (installed && !dependencyWatchers.has(dep.id)) continue;
          const sibling = pluginSourceDirectory(
            resolve(directory, ".."),
            dep.id,
          );
          const { manifest: declared } = await readPluginDescription(sibling);
          if (declared.id !== dep.id || declared.version !== dep.version)
            throw new Error(`Dependency identity mismatch: ${dep.id}`);
          if (!dependencyWatchers.has(dep.id))
            dependencyWatchers.set(
              dep.id,
              watch(sibling, { recursive: true }, (_event, filename) => {
                if (
                  !filename ||
                  filename.split(/[\\/]/).some((part) => excluded.has(part))
                )
                  return;
                clearTimeout(debounce);
                debounce = setTimeout(() => void build(), 250);
              }),
            );
          await collect(sibling);
        }
        visiting.delete(manifest.id);
        visited.add(manifest.id);
        directories.push(source);
      }
      await collect(directory);
      const hash = createHash("sha256")
        .update(sdkStamp)
        .update(current.sessionId);
      async function fingerprint(folder) {
        for (const entry of (
          await readdir(folder, { withFileTypes: true })
        ).sort((a, b) => a.name.localeCompare(b.name))) {
          if (excluded.has(entry.name)) continue;
          hash.update(entry.name);
          const path = join(folder, entry.name);
          if (entry.isDirectory()) await fingerprint(path);
          else if (entry.isFile()) hash.update(await readFile(path));
        }
      }
      for (const source of directories) {
        hash.update(source);
        await fingerprint(source);
      }
      const inputDigest = hash.digest("hex");
      if (inputDigest === previousInput) return;
      previousInput = inputDigest;
      const deployRoots = [];
      for (const source of directories) {
        const buildRoot = join(state, `build-${randomUUID()}`);
        const deployRoot = join(state, `deploy-${randomUUID()}`);
        staged.push(buildRoot, deployRoot);
        await mkdir(buildRoot, { recursive: true });
        for (const name of await readdir(source)) {
          if (excluded.has(name)) continue;
          await cp(join(source, name), join(buildRoot, name), {
            recursive: true,
            filter: (path) =>
              !resolve(path)
                .slice(source.length + 1)
                .split(/[\\/]/)
                .some((part) => excluded.has(part)),
          });
        }
        const modules = join(buildRoot, "node_modules");
        await mkdir(join(modules, "@modera"), { recursive: true });
        const linkType = process.platform === "win32" ? "junction" : "dir";
        for (const name of await readdir(join(source, "node_modules"))) {
          if (name === "@modera" || name.startsWith(".")) continue;
          await symlink(
            join(source, "node_modules", name),
            join(modules, name),
            linkType,
          );
        }
        const localModera = await readdir(
          join(source, "node_modules/@modera"),
        ).catch((error) => {
          if (error.code === "ENOENT") return [];
          throw error;
        });
        for (const name of new Set([
          ...localModera,
          "contracts",
          "plugin-sdk",
          "plugin-build",
        ])) {
          const liveSdk = ["contracts", "plugin-sdk", "plugin-build"].includes(
            name,
          );
          await symlink(
            liveSdk
              ? join(sdk, name)
              : join(source, "node_modules/@modera", name),
            join(modules, "@modera", name),
            linkType,
          );
        }
        await new Promise((ok, fail) => {
          const child = spawn(
            process.execPath,
            [join(sdk, "plugin-build/dist/dev-compile.mjs"), buildRoot],
            { stdio: "inherit", windowsHide: true },
          );
          child.once("error", fail);
          child.once("exit", (code) =>
            code === 0 ? ok() : fail(new Error("Plugin build failed")),
          );
        });
        const { manifest, package: pkg } =
          await readPluginDescription(buildRoot);
        await mkdir(deployRoot, { recursive: true });
        await cp(
          join(buildRoot, pkg.pal.manifest),
          join(deployRoot, pkg.pal.manifest),
        );
        await cp(
          join(buildRoot, "package.json"),
          join(deployRoot, "package.json"),
        );
        await symlink(
          join(source, "node_modules"),
          join(deployRoot, "node_modules"),
          linkType,
        );
        const roots = new Set([
          manifest.main.replace(/^\.\//, "").split("/")[0],
          ...Object.values(manifest.frontends ?? {}).map(
            (f) => f.root.split("/")[0],
          ),
          ...Object.values(manifest.hostRenderers ?? {}).map(
            (f) => f.root.split("/")[0],
          ),
        ]);
        for (const root of roots) {
          if (!root || root === "." || root === ".." || root === "node_modules")
            throw new Error("Unsafe development resource root");
          await cp(join(buildRoot, root), join(deployRoot, root), {
            recursive: true,
          });
        }
        deployRoots.push(deployRoot);
        await removeSnapshot(buildRoot);
      }
      await request("/deploy", { directories: deployRoots });
      const previous = lastGood;
      lastGood = deployRoots;
      if (previous) for (const path of previous) await removeSnapshot(path);
      deployedSession = descriptor.sessionId;
      // Keep the stamp captured before building: SDK changes during deployment
      // must trigger another build on the next heartbeat.
      console.log(
        `[modera-dev] 已重载 ${directories.map((d) => basename(d)).join(", ")}`,
      );
    } catch (error) {
      console.error(`[modera-dev] ${error.message}；保留上一版`);
    } finally {
      for (const path of staged)
        if (!lastGood?.includes(path))
          await removeSnapshot(path).catch(console.error);
      busy = false;
      if (pending && !stopped) {
        pending = false;
        void build();
      }
    }
  }
  let debounce;
  watchers.push(
    watch(directory, { recursive: true }, (_event, filename) => {
      if (
        !filename ||
        filename.split(/[\\/]/).some((part) => excluded.has(part))
      )
        return;
      clearTimeout(debounce);
      debounce = setTimeout(() => void build(), 250);
    }),
  );
  let sdkStamp;
  const heartbeat = setInterval(async () => {
    if (stopped) return;
    try {
      if (busy) {
        if (lastGood) await request("/heartbeat", {});
        return;
      }
      const current = JSON.parse(
        await readFile(
          join(host, "modera-app/artifacts/dev-bridge/session.json"),
          "utf8",
        ),
      );
      const stamp = await readFile(
        join(host, "modera-app/artifacts/devkit-state.json"),
        "utf8",
      );
      if (current.sessionId !== deployedSession || stamp !== sdkStamp) {
        sdkStamp = stamp;
        await build();
      } else if (lastGood) await request("/heartbeat", {});
    } catch {} // Host can restart while the watcher stays alive.
  }, 2000);
  async function close() {
    stopped = true;
    clearInterval(heartbeat);
    clearTimeout(debounce);
    watchers.forEach((w) => w.close());
    dependencyWatchers.forEach((w) => w.close());
    while (busy) await new Promise((ok) => setTimeout(ok, 100));
    try {
      if (lastGood) await request("/detach", {});
    } catch {}
    await restore(links);
    if (lastGood) for (const path of lastGood) await removeSnapshot(path);
    process.exit(0);
  }
  process.on("message", (message) => {
    if (message?.type === "modera-dev-stop") void close();
  });
  process.once("SIGINT", () => void close());
  process.once("SIGTERM", () => void close());
  console.log(`[modera-dev] 监听 ${directory}`);
  await build();
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--host");
  await startPluginDev(
    args[0] && args[0] !== "--host" ? args[0] : process.cwd(),
    at >= 0
      ? args[at + 1]
      : (process.env.MODERA_HOST_WORKSPACE ??
          resolve(process.cwd(), "../../modera")),
  );
}
