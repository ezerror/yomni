import { pluginPath } from "../tools/workspace-paths.mjs";
import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import { scanPluginDirectories } from "../apps/desktop/src/main/plugins/plugin-directory";
import { buildPlugin, discoverPlugins } from "../tools/plugin-build/build.mjs";
import { pluginManifest } from "./plugin-manifest";

const execFileAsync = promisify(execFile);
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const pluginsRoot = pluginPath("");

/**
 * Files a consumer needs at runtime. Everything else in a plugin directory is
 * an author-side input: `src/` and `ui/` are compiled into `dist/` before the
 * host ever reads them.
 */
const runtimeFiles = new Set([
  "plugin.json",
  "package.json",
  "README.md",
  "LICENSE",
  "NOTICE",
]);

interface PackResult {
  filename: string;
  files?: { path: string }[];
}

interface TarEntry {
  path: string;
  body: Buffer;
}

/**
 * Reads a gzipped tar the way `tar -xzf` would. npm tarballs are ustar with
 * short paths, so regular files, directories and the pax/long-name records npm
 * emits for an over-long path are all this needs — which keeps the packaging
 * check free of a tar dependency.
 */
function readTar(archive: Buffer): TarEntry[] {
  const entries: TarEntry[] = [];
  let offset = 0;
  let longName = "";
  while (offset + 512 <= archive.length) {
    const header = archive.subarray(offset, offset + 512);
    if (!header.some(byte => byte !== 0)) break;
    const field = (start: number, length: number) =>
      header
        .subarray(start, start + length)
        .toString("utf8")
        .replace(/\0[\s\S]*$/, "")
        .trim();
    const size = Number.parseInt(field(124, 12) || "0", 8);
    const kind = String.fromCharCode(header[156] ?? 0);
    const body = archive.subarray(offset + 512, offset + 512 + size);
    offset += 512 + Math.ceil(size / 512) * 512;
    if (kind === "x" || kind === "g" || kind === "L") {
      const text = body.toString("utf8");
      longName =
        kind === "L"
          ? text.replace(/\0[\s\S]*$/, "")
          : (/(?:^|\n)\d* ?path=([\s\S]*?)\n/.exec(text)?.[1] ?? longName);
      continue;
    }
    const prefix = field(345, 155);
    const name = longName || (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100));
    longName = "";
    if (kind === "5" || name.endsWith("/")) continue;
    entries.push({ path: name, body });
  }
  return entries;
}

/**
 * Runs npm's CLI with the running Node binary so a shell never sees the
 * arguments: a temporary directory may contain spaces, and quoting it through
 * a shell is the usual way this breaks.
 */
async function npmInvocation(): Promise<{ command: string; prefix: string[] }> {
  const cli = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  try {
    await access(cli);
    return { command: process.execPath, prefix: [cli] };
  } catch {
    return {
      command: process.platform === "win32" ? "npm.cmd" : "npm",
      prefix: [],
    };
  }
}

/**
 * Publishes a plugin the way `npm publish` would and unpacks the result
 * outside the repository, so nothing the plugin loads can come from the
 * checkout. npm unpacks a tarball into `package/`, which makes the unpack
 * directory itself a plugins root.
 */
async function packPlugin(id: string) {
  const directory = join(pluginsRoot, id);
  // dist/ is not committed, so build first: this is what a release ships.
  await buildPlugin(directory);
  const destination = await mkdtemp(join(tmpdir(), `modera-pack-${id}-`));
  const { command, prefix } = await npmInvocation();
  const { stdout } = await execFileAsync(
    command,
    [...prefix, "pack", "--json", "--pack-destination", destination],
    { cwd: directory },
  );
  const packed = (JSON.parse(stdout) as PackResult[])[0]!;
  const entries = readTar(gunzipSync(await readFile(join(destination, packed.filename))));
  const unpacked = join(destination, "unpacked");
  for (const entry of entries) {
    const target = join(unpacked, entry.path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, entry.body);
  }
  return { destination, unpacked, entries, packed };
}

describe("plugin packaging", () => {
  // Every case below builds a plugin and shells out to npm, so the 5s default
  // is far too tight once the rest of the suite is competing for the machine.
  it("whitelists the runtime artifact in every plugin package", async () => {
    const directories = await discoverPlugins(pluginsRoot);
    expect(directories.length).toBeGreaterThanOrEqual(10);
    for (const directory of directories) {
      const manifest = JSON.parse(await readFile(join(directory, "plugin.json"), "utf8"));
      const packageJson = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
      // Without this the tarball ships src/ and ui/ and omits nothing, which is
      // the source tree rather than the thing the host loads.
      expect(packageJson.files, directory).toContain("plugin.json");
      expect(packageJson.files, directory).toContain("dist");
      expect(packageJson.files, directory).not.toContain("README.md");
      expect(packageJson.files, directory).not.toContain("GUIDE.zh-CN.md");
      expect(manifest.main, directory).toMatch(/^dist\//);
    }
  }, 60_000);

  it("packs a plugin as the runtime artifact and nothing else", async () => {
    const { destination, packed } = await packPlugin("memory");
    try {
      const paths = (packed.files ?? []).map(file => file.path);
      expect(paths).toContain("plugin.json");
      expect(paths).toContain(pluginManifest("memory").main);
      // Anything outside the runtime allowlist has to be build output under
      // dist/. A `.ts`/`.tsx` entry means sources leaked into the release.
      const strays = paths.filter(path => !runtimeFiles.has(path) && !path.startsWith("dist/"));
      expect(strays).toEqual([]);
      expect(paths.filter(path => /\.tsx?$/.test(path))).toEqual([]);
    } finally {
      await rm(destination, { recursive: true, force: true });
    }
  }, 120_000);

  it("loads a packed plugin from outside the repository with its tools and panel intact", async () => {
    const { destination, unpacked } = await packPlugin("memory");
    try {
      const scan = await scanPluginDirectories([unpacked]);
      expect(scan.errors).toEqual([]);
      expect(scan.sources).toHaveLength(1);
      const source = scan.sources[0]!;
      expect(source.manifest.id).toBe("modera.memory");
      const resourcePath = source.resourcePath;
      if (!resourcePath) throw new Error("A packed plugin must carry its resource path");
      // The unpack directory is a plugins root, so the plugin sits one level
      // deeper than it does in the checkout. Across drives `relative` yields
      // an absolute path rather than a `..`-prefixed one.
      const escape = relative(repositoryRoot, resourcePath);
      expect(escape.startsWith("..") || isAbsolute(escape), escape).toBe(true);
      // This is what makes the check meaningful: the plugin cannot borrow the
      // checkout's node_modules, so anything it loads is provided by the host.
      const fromPlugin = createRequire(join(resourcePath, "package.json"));
      expect(() => fromPlugin.resolve("better-sqlite3")).toThrow();

      const declared = source.manifest.tools?.map(tool => tool.id);
      expect(declared).toBeDefined();
      const storagePath = join(destination, "storage");
      const module = await source.load();
      try {
        const contribution = await module.activate({
          pluginId: source.manifest.id,
          resourcePath,
          storagePath,
          grantedPermissions: new Set(source.manifest.permissions),
          signal: new AbortController().signal,
        });
        expect(contribution?.tools?.map(tool => tool.definition.id)).toEqual(declared);

        const panel = await source.readFrontend!("settings", "settings.html");
        expect(panel.mime).toBe("text/html");
        expect(new TextDecoder().decode(panel.body)).toContain("<");
      } finally {
        // Unload the way the host does: the worker holds the database open.
        await module.deactivate?.();
      }
    } finally {
      await rm(destination, { recursive: true, force: true });
    }
  }, 120_000);

  it("packs every plugin into a package the host can scan and load", async () => {
    for (const directory of await discoverPlugins(pluginsRoot)) {
      const id = directory.split(/[\\/]/).pop()!;
      const { destination, unpacked } = await packPlugin(id);
      try {
        const scan = await scanPluginDirectories([unpacked]);
        expect(scan.errors, id).toEqual([]);
        expect(scan.sources, id).toHaveLength(1);
        const source = scan.sources[0]!;
        expect(typeof (await source.load()).activate, id).toBe("function");
        for (const [name, definition] of Object.entries(source.manifest.frontends ?? {})) {
          const asset = await source.readFrontend!(name, definition.entry);
          expect(asset.body.length, `${id}:${name}`).toBeGreaterThan(0);
        }
      } finally {
        await rm(destination, { recursive: true, force: true });
      }
    }
  }, 300_000);
});
