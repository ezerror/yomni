import { extname, join } from "node:path";
import {
  createPackageFromFiles,
  extractFile,
  getRawHeader,
  uncache,
} from "@electron/asar";
import { physicalFiles } from "./physical-files.mjs";

const { lstat, readdir, realpath, rm, writeFile } = physicalFiles;

// These packages use their resource directories outside Electron's virtual
// filesystem, including external commands, native loaders and asset delivery.
const physicalPlugins = new Set([
  "app-assistants",
  "browser",
  "content",
  "file-manager",
  "filesystem",
  "history-search",
  "knowledge",
  "local-embeddings",
  "memory",
  "model-cli",
  "pets",
  "pi-agent",
  "search",
  "skills",
  "ssh",
  "visualize",
]);
const physicalExtensions = new Set([
  ".bat",
  ".cmd",
  ".com",
  ".dll",
  ".dylib",
  ".exe",
  ".msi",
  ".node",
  ".ps1",
  ".py",
  ".pyd",
  ".sh",
  ".so",
  ".wasm",
]);

export async function statIfPresent(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  }
}

/** Archive only product staging files. Keep the original package lookup paths. */
export async function archiveBundledPlugins(resources, lock) {
  const root = await realpath(resources);
  const packages = join(root, "plugins");
  if (!(await lstat(packages)).isDirectory())
    throw new Error("Invalid bundled plugin staging directory");
  const archive = join(root, "plugins.asar");
  const layout = join(packages, "layout.json");
  if ((await statIfPresent(layout)) || (await statIfPresent(archive)))
    throw new Error("Bundled plugin archive already staged");
  const archived = [];
  const files = [];
  for (const { directory } of lock.plugins) {
    if (physicalPlugins.has(directory)) continue;
    // The lock's names are single path components. Require a real child before
    // walking and later removing the now-archived staging directory.
    const source = join(packages, directory);
    if (
      !/^[a-z0-9][a-z0-9-]*$/.test(directory) ||
      (await realpath(source)) !== source ||
      !(await lstat(source)).isDirectory()
    )
      throw new Error(`Invalid bundled plugin staging path: ${directory}`);
    const entries = await readdir(source, {
      withFileTypes: true,
      recursive: true,
    });
    if (
      entries.some(
        (entry) =>
          (!entry.isDirectory() && !entry.isFile()) ||
          (entry.isFile() &&
            physicalExtensions.has(extname(entry.name).toLowerCase())),
      )
    )
      continue;
    archived.push(directory);
    files.push(
      source,
      ...entries.map((entry) => join(entry.parentPath, entry.name)).sort(),
    );
  }
  if (!archived.length) return undefined;
  await createPackageFromFiles(packages, archive, files);
  await openBundledPluginArchive(resources, new Set(archived));
  for (const directory of archived)
    await rm(join(packages, directory), { recursive: true });
  await writeFile(layout, JSON.stringify({ format: 1, archived }) + "\n", {
    flag: "wx",
  });
  return archive;
}

/** Inspect the ASAR in plain Node without materializing any of its entries. */
export async function openBundledPluginArchive(resources, archived) {
  const archive = join(resources, "plugins.asar");
  const metadata = await statIfPresent(archive);
  if (await statIfPresent(archive + ".unpacked"))
    throw new Error("Unexpected unpacked bundled plugin archive");
  if (!archived.size) {
    if (metadata) throw new Error("Unexpected bundled plugin archive");
    return undefined;
  }
  if (!metadata?.isFile()) throw new Error("Missing bundled plugin archive");
  uncache(archive);
  const { header, headerSize } = getRawHeader(archive);
  if (
    Object.keys(header.files).length !== archived.size ||
    [...archived].some((name) => !Object.hasOwn(header.files, name))
  )
    throw new Error("Unexpected bundled plugin archive inventory");
  const dataSize = metadata.size - 8 - headerSize;
  const files = new Set();
  function walk(children, prefix) {
    for (const [name, entry] of Object.entries(children)) {
      const path = prefix + name;
      if (
        !name ||
        name === "." ||
        name === ".." ||
        /[\\/:\x00-\x1f]/.test(name) ||
        entry.unpacked ||
        Object.hasOwn(entry, "link")
      )
        throw new Error(`Invalid bundled plugin archive member: ${path}`);
      if (entry.files) {
        walk(entry.files, path + "/");
      } else {
        const offset = Number(entry.offset);
        if (
          !Number.isSafeInteger(offset) ||
          !Number.isSafeInteger(entry.size) ||
          offset < 0 ||
          entry.size < 0 ||
          entry.size > dataSize - offset
        )
          throw new Error(`Invalid bundled plugin archive member: ${path}`);
        files.add(path);
      }
    }
  }
  for (const directory of archived) {
    const entry = header.files[directory];
    if (!entry.files || entry.unpacked || Object.hasOwn(entry, "link"))
      throw new Error(`Invalid bundled plugin archive directory: ${directory}`);
    walk(entry.files, directory + "/");
  }
  const requireFile = async (directory, path) => {
    const member = directory + "/" + path.slice(2);
    if (!files.has(member))
      throw new Error(`Missing bundled plugin archive member: ${member}`);
    return join(...member.split("/"));
  };
  return {
    requireFile,
    async readJson(directory, path) {
      const member = await requireFile(directory, path);
      return JSON.parse(extractFile(archive, member, false).toString("utf8"));
    },
  };
}
