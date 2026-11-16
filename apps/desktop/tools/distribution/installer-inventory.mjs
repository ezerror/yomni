import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { readInstallerPayload } from "./installer-integrity.mjs";
import { verifyBundledProduct } from "./bundled-product.mjs";

const exec = promisify(execFile);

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
    const listing = (await run(["-tf", archive], 16 * 1024 * 1024)).stdout
      .toString("utf8")
      .trim()
      .split(/\r?\n/);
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
    const member = (path) => {
      const matches = entries.get(path) ?? [];
      if (matches.length !== 1)
        throw new Error(`Installer member missing or duplicated: ${path}`);
      const rows = detailRows.get(matches[0]) ?? [];
      const fields = rows[0]?.trim().split(/\s+/);
      const maximum = 128 * 1024 * 1024;
      if (
        rows.length !== 1 ||
        !fields?.[0]?.startsWith("-") ||
        !/^\d+$/.test(fields[4] ?? "") ||
        Number(fields[4]) > maximum
      )
        throw new Error(
          `Installer member is not a bounded regular file: ${path}`,
        );
      sizes.set(path, Number(fields[4]));
      return matches[0];
    };
    const lockPath = "resources/plugins/lock.json";
    const lock = JSON.parse(
      (await run(["-xOf", archive, member(lockPath)])).stdout.toString("utf8"),
    );
    if (
      lock?.format !== 2 ||
      !Array.isArray(lock.plugins) ||
      lock.plugins.length > 128
    )
      throw new Error("Invalid installer plugin lock");
    const paths = [
      "resources/app/package.json",
      "resources/config/default.yml",
      "resources/host-runtime.json",
      lockPath,
    ];
    for (const entry of listing) {
      const path = entry.replace(/^\.\//, "");
      if (!path.startsWith("resources/skills/") || path.endsWith("/")) continue;
      if (
        /[\\:\x00-\x1f]/.test(path) ||
        path.split("/").some((part) => !part || part === "." || part === "..")
      )
        throw new Error("Invalid installer skill resource path");
      paths.push(path);
    }
    for (const item of lock.plugins) {
      if (
        typeof item.directory !== "string" ||
        !/^[a-z0-9][a-z0-9-]*$/.test(item.directory)
      )
        throw new Error("Invalid installer package path");
      const prefix = "resources/plugins/" + item.directory + "/";
      const leaves = listing.filter((path) => {
        const normalized = path.replace(/^\.\//, "");
        return normalized.startsWith(prefix) && !normalized.endsWith("/");
      });
      if (!leaves.length) throw new Error("Installer plugin directory missing");
      for (const path of leaves) {
        const normalized = path.replace(/^\.\//, "");
        if (
          /[\\:\x00-\x1f]/.test(normalized) ||
          normalized
            .split("/")
            .some((part) => !part || part === "." || part === "..")
        )
          throw new Error("Invalid installer resource path");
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
        paths.filter((path) => path.startsWith("resources/plugins/")).length ||
      paths.length > 100000
    )
      throw new Error("Unexpected installer plugin package inventory");
    await mkdir(product);
    const selected = paths.map(member);
    if (
      [...sizes.values()].reduce((sum, size) => sum + size, 0) >
      1024 * 1024 * 1024
    )
      throw new Error("Installer plugin inventory exceeds extraction budget");
    // Only these exact leaf members are extracted; archive parent links are never selected.
    const selection = join(root, "selected-files.txt");
    await writeFile(selection, selected.join("\n") + "\n", "utf8");
    await run(
      [
        "-xf",
        archive,
        "-C",
        product,
        "--no-same-owner",
        "--no-same-permissions",
        "-T",
        selection,
      ],
      undefined,
      600000,
    );
    for (const path of paths) {
      const target = join(product, path);
      const stat = await lstat(target);
      if (
        !stat.isFile() ||
        stat.isSymbolicLink() ||
        stat.size > 64 * 1024 * 1024
      )
        throw new Error(`Invalid installer file: ${path}`);
      for (
        let parent = dirname(target);
        parent !== product;
        parent = dirname(parent)
      )
        if ((await lstat(parent)).isSymbolicLink())
          throw new Error("Installer parent link forbidden");
    }
    return await verifyBundledProduct(product, expected);
  } finally {
    const inside = relative(resolve(tmpdir()), root);
    if (!inside || inside.startsWith("..") || isAbsolute(inside))
      throw new Error("Unsafe installer verification directory");
    await rm(root, { recursive: true, force: true });
  }
}
