import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { readInstallerPayload } from "./installer-integrity.mjs";
import { verifyBundledProduct } from "./bundled-product.mjs";
import { physicalFiles } from "./physical-files.mjs";
import { packageApi } from "../../../../tools/bundled-plugins.mjs";
import {
  CONSOLE_NODE_DIRECTORY,
  CONSOLE_NODE_EXECUTABLE_LIMIT,
  CONSOLE_NODE_MEMBERS,
} from "./console-node.mjs";

const exec = promisify(execFile);
const { lstat, mkdir, mkdtemp, rm, writeFile } = physicalFiles;
const consoleNodePath = `resources/${CONSOLE_NODE_DIRECTORY}/node.exe`;
const pluginRoot = "resources/plugins";
const pluginArchivePath = "resources/plugins.asar";
const pluginInventoryLimit = 1024 * 1024 * 1024;

function validateResourcePath(path) {
  if (
    /[\\:\x00-\x1f]/.test(path) ||
    path.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw new Error("Invalid installer resource path");
}

/** Windows ships libarchive tar. Read known members, never execute the installer. */
export async function inspectInstaller(bytes, expected) {
  const payload = readInstallerPayload(bytes);
  const root = await mkdtemp(join(tmpdir(), "yomni-installer-inventory-"));
  const archive = join(root, "application.7z");
  const product = join(root, "product");
  const tar =
    process.platform === "win32"
      ? join(process.env.SystemRoot ?? "C:\\Windows", "System32/tar.exe")
      : "tar";
  const run = async (args, maxBuffer = 2 * 1024 * 1024, timeout = 180000) =>
    exec(tar, args, {
      encoding: "buffer",
      maxBuffer,
      timeout,
      windowsHide: true,
    });
  try {
    await writeFile(archive, payload);
    const listMembers = async (selection = []) =>
      (await run(["-tf", archive, ...selection], 16 * 1024 * 1024)).stdout
        .toString("utf8")
        .trim()
        .split(/\r?\n/);
    const listing = await listMembers();
    const details = (await run(["-tvf", archive], 16 * 1024 * 1024)).stdout
      .toString("utf8")
      .split(/\r?\n/);
    const sizes = new Map();
    const entries = new Map();
    for (const entry of listing) {
      const key = entry.replace(/^\.\//, "");
      const matches = entries.get(key) ?? [];
      matches.push(entry);
      entries.set(key, matches);
    }
    const detailRows = new Map();
    for (const line of details) {
      const name = line.trim().match(/^(?:\S+\s+){8}(.+)$/)?.[1];
      if (!name) continue;
      const rows = detailRows.get(name) ?? [];
      rows.push(line);
      detailRows.set(name, rows);
    }
    const member = (path, type = "-") => {
      const matches = entries.get(path) ?? [];
      if (matches.length !== 1)
        throw new Error(`Installer member missing or duplicated: ${path}`);
      const rows = detailRows.get(matches[0]) ?? [];
      const fields = rows[0]?.trim().split(/\s+/);
      const maximum =
        path === pluginArchivePath ? pluginInventoryLimit : 128 * 1024 * 1024;
      if (
        rows.length !== 1 ||
        !fields?.[0]?.startsWith(type) ||
        !/^\d+$/.test(fields[4] ?? "") ||
        Number(fields[4]) > maximum
      )
        throw new Error(
          `Installer member has an invalid type or size: ${path}`,
        );
      sizes.set(path, Number(fields[4]));
      return matches[0];
    };
    const lockPath = `${pluginRoot}/lock.json`;
    const lock = JSON.parse(
      (await run(["-xOf", archive, member(lockPath)])).stdout.toString("utf8"),
    );
    if (
      lock?.format !== 2 ||
      !Array.isArray(lock.plugins) ||
      lock.plugins.length > 128
    )
      throw new Error("Invalid installer plugin lock");
    const directories = new Set();
    for (const { directory } of lock.plugins) {
      if (
        typeof directory !== "string" ||
        !/^[a-z0-9][a-z0-9-]*$/.test(directory) ||
        directories.has(directory)
      )
        throw new Error("Invalid installer package path");
      directories.add(directory);
    }
    const layoutPath = `${pluginRoot}/layout.json`;
    const hasLayout = entries.has(layoutPath);
    const adjacentArchiveFiles = `${pluginArchivePath}.unpacked`;
    if (
      listing.some((entry) => {
        const path = entry.replace(/^\.\//, "").toLowerCase();
        return (
          path === adjacentArchiveFiles ||
          path.startsWith(adjacentArchiveFiles + "/")
        );
      })
    )
      throw new Error("Unexpected unpacked installer plugin archive");
    const archiveMembers = listing.filter((entry) => {
      const path = entry.replace(/^\.\//, "").toLowerCase();
      return (
        path === pluginArchivePath || path.startsWith(pluginArchivePath + "/")
      );
    });
    if (
      hasLayout !== archiveMembers.length > 0 ||
      archiveMembers.some(
        (path) => path.replace(/^\.\//, "") !== pluginArchivePath,
      )
    )
      throw new Error("Invalid installer plugin archive layout");
    let archived = new Set();
    if (hasLayout) {
      const layout = JSON.parse(
        (await run(["-xOf", archive, member(layoutPath)])).stdout.toString(
          "utf8",
        ),
      );
      const { parseBundledPluginLayout } = await packageApi();
      archived = parseBundledPluginLayout(layout, [...directories]);
      if (!archived.size) throw new Error("Invalid installer plugin layout");
    }
    const metadata = [
      "resources/app/package.json",
      "resources/config/default.yml",
      "resources/host-runtime.json",
      ...(hasLayout ? [pluginArchivePath] : []),
      ...CONSOLE_NODE_MEMBERS.map(
        (name) => `resources/${CONSOLE_NODE_DIRECTORY}/${name}`,
      ).filter((path) => entries.has(path)),
    ];
    const paths = [...metadata, lockPath, ...(hasLayout ? [layoutPath] : [])];
    for (const entry of listing) {
      const path = entry.replace(/^\.\//, "");
      if (!path.startsWith("resources/skills/") || path.endsWith("/")) continue;
      validateResourcePath(path);
      paths.push(path);
    }
    for (const directory of directories) {
      if (archived.has(directory)) continue;
      const prefix = `${pluginRoot}/${directory}/`;
      const leaves = listing.filter((path) => {
        const normalized = path.replace(/^\.\//, "");
        return normalized.startsWith(prefix) && !normalized.endsWith("/");
      });
      if (!leaves.length) throw new Error("Installer plugin directory missing");
      for (const path of leaves) {
        const normalized = path.replace(/^\.\//, "");
        validateResourcePath(normalized);
        paths.push(normalized);
      }
    }
    if (new Set(paths).size !== paths.length)
      throw new Error("Duplicate installer package path");
    const archivedPackages = listing.filter(
      (path) =>
        /^\.?\/?resources\/plugins\/.+/.test(path) && !path.endsWith("/"),
    );
    if (
      archivedPackages.length !==
        paths.filter((path) => path.startsWith(pluginRoot + "/")).length ||
      paths.length > 100000
    )
      throw new Error("Unexpected installer plugin package inventory");
    const trees = [pluginRoot, "resources/skills"];
    const selection = [...trees, ...metadata.map((path) => member(path))];
    const pendingFiles = new Set(paths);
    const seen = new Set();
    // Validate exactly the entries tar will select, including explicit directories.
    for (const entry of await listMembers(selection)) {
      const path = entry.replace(/^\.\//, "");
      const name = path.replace(/\/$/, "");
      validateResourcePath(name);
      const key = process.platform === "win32" ? name.toLowerCase() : name;
      if (seen.has(key))
        throw new Error("Duplicate installer resource: " + path);
      seen.add(key);
      if (pendingFiles.delete(path)) {
        member(path);
      } else if (
        (path.endsWith("/") || trees.includes(name)) &&
        trees.some((tree) => name === tree || name.startsWith(tree + "/"))
      ) {
        member(path, "d");
      } else throw new Error("Unexpected installer resource: " + path);
    }
    if (pendingFiles.size)
      throw new Error("Installer selection is missing required contents");
    const inventoryBytes = [...sizes.values()].reduce(
      (sum, size) => sum + size,
      0,
    );
    const consoleNodeBytes = sizes.get(consoleNodePath) ?? 0;
    if (inventoryBytes - consoleNodeBytes > pluginInventoryLimit)
      throw new Error("Installer plugin inventory exceeds extraction budget");
    // The included subtrees contain only the verified files and genuine directories.
    // Passing one tar pattern per file is quadratic for the Windows libarchive matcher.
    await mkdir(product);
    await run(
      [
        "-xf",
        archive,
        "-C",
        product,
        "--no-same-owner",
        "--no-same-permissions",
        ...selection,
      ],
      undefined,
      600000,
    );
    const checkedParents = new Set([product]);
    for (const path of paths) {
      const target = join(product, path);
      const stat = await lstat(target);
      const maximum =
        path === consoleNodePath
          ? CONSOLE_NODE_EXECUTABLE_LIMIT
          : path === pluginArchivePath
            ? pluginInventoryLimit
            : 64 * 1024 * 1024;
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maximum)
        throw new Error(`Invalid installer file: ${path}`);
      for (
        let parent = dirname(target);
        !checkedParents.has(parent);
        parent = dirname(parent)
      ) {
        if (!(await lstat(parent)).isDirectory())
          throw new Error("Invalid installer parent directory");
        checkedParents.add(parent);
      }
    }
    return await verifyBundledProduct(product, expected);
  } finally {
    const inside = relative(resolve(tmpdir()), root);
    if (!inside || inside.startsWith("..") || isAbsolute(inside))
      throw new Error("Unsafe installer verification directory");
    await rm(root, { recursive: true, force: true });
  }
}
