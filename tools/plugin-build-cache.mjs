import { readPluginDescription } from "../packages/plugin-build/dist/package-description.mjs";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";

const generated = new Set([
  ".git",
  ".cache",
  ".test-cache",
  "artifacts",
  "dist",
  "node_modules",
  "release",
]);

function sourceFile(path) {
  return !path.split(/[\\/]/).some((part) => generated.has(part));
}

async function sourceFiles(directory) {
  const gitFiles = await new Promise((done) => {
    execFile(
      "git",
      ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
      { cwd: directory, maxBuffer: 16 * 1024 * 1024 },
      (error, output) => done(error ? null : output),
    );
  });
  if (gitFiles !== null)
    return gitFiles.split("\0").filter((file) => file && sourceFile(file));
  const files = [];
  async function visit(path) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const file = join(path, entry.name);
      if (!sourceFile(relative(directory, file))) continue;
      if (entry.isDirectory()) await visit(file);
      else files.push(relative(directory, file));
    }
  }
  await visit(directory);
  return files;
}

export async function pluginBuildFingerprint(directory, sharedInputs = []) {
  const hash = createHash("sha256");
  for (const file of (await sourceFiles(directory)).sort()) {
    hash.update(file);
    const path = join(directory, file);
    hash.update(existsSync(path) ? await readFile(path) : "<deleted>");
  }
  for (const input of sharedInputs) {
    hash.update(resolve(input));
    hash.update(await readFile(input));
  }
  return hash.digest("hex");
}

export async function pluginBuildOutputs(directory) {
  const { manifest } = await readPluginDescription(directory);
  const required = [
    ...(manifest.main ? [manifest.main] : []),
    ...Object.values(manifest.frontends ?? {}).map(({ root, entry }) =>
      join(root, entry),
    ),
    ...Object.values(manifest.hostRenderers ?? {}).map(({ root, entry }) =>
      join(root, entry),
    ),
  ];
  if (required.some((file) => !file || !existsSync(join(directory, file))))
    return null;
  const dist = join(directory, "dist");
  if (!existsSync(dist)) return null;
  const outputs = [];
  async function visit(path) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const file = join(path, entry.name);
      if (entry.isDirectory()) await visit(file);
      else if (entry.isFile()) outputs.push(relative(directory, file));
    }
  }
  await visit(dist);
  return outputs.length ? outputs.sort() : null;
}

export function cachedPluginBuild(directory, fingerprint, outputs, cache) {
  const entry = cache.plugins?.[resolve(directory)];
  return Boolean(
    outputs &&
      entry?.fingerprint === fingerprint &&
      entry.outputs?.length &&
      entry.outputs.every((file) => existsSync(join(directory, file))),
  );
}

export async function readPluginBuildCache(path) {
  try {
    const cache = JSON.parse(await readFile(path, "utf8"));
    return cache.format === 1 && cache.plugins
      ? cache
      : { format: 1, plugins: {} };
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError)
      return { format: 1, plugins: {} };
    throw error;
  }
}

export async function writePluginBuildCache(path, cache) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(cache) + "\n");
  await rename(temporary, path);
}
