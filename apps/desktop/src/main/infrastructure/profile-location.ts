import {
  cp,
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { existsSync, readFileSync, createReadStream } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import Database from "better-sqlite3";
import { parse, stringify } from "yaml";
import { hasProfileWorktrees } from "./profile-worktrees";
import { assertInstalledProfileLocation } from "./development-profile.mjs";

export class ProfileRelocationBlockedError extends Error {
  readonly reason = "registered-worktrees" as const;

  constructor() {
    super(
      "Archive or remove the Git worktrees in the application data directory, then try again.",
    );
  }
}

async function assertNoWorktrees(source: string) {
  if (await hasProfileWorktrees(source))
    throw new ProfileRelocationBlockedError();
}

export function profileLocation(home: string, explicit?: string) {
  if (explicit) return resolve(explicit);
  const file = join(home, ".yomni-location.json");
  if (!existsSync(file)) return join(home, ".yomni");
  const value = JSON.parse(readFileSync(file, "utf8"));
  if (typeof value.path !== "string" || !isAbsolute(value.path))
    throw new Error("Invalid Yomni storage location");
  return resolve(value.path);
}
const inside = (root: string, path: string) => {
  const part = relative(root, path);
  return (
    !part ||
    (part !== ".." && !part.startsWith(".." + sep) && !isAbsolute(part))
  );
};
const pathField =
  /^(?:path|file|directory|root|cwd|workspacePath|storagePath|sourcePath|targetPath|workingDirectory|baseDirectory)$/i;
/** Rebase structured location fields only. Prose, secret records and opaque bytes stay unchanged. */
export function relocatePaths(
  value: unknown,
  source: string,
  target: string,
  field = "",
): unknown {
  if (typeof value === "string") {
    if (pathField.test(field) && isAbsolute(value) && inside(source, value))
      return join(target, relative(source, value));
    return value;
  }
  if (Array.isArray(value))
    return value.map((item) => relocatePaths(item, source, target, field));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      relocatePaths(item, source, target, key),
    ]),
  );
}
const opaque =
  /(?:^|[/\\])(?:node_modules|site-packages|vendor|workspaces|worktrees|resources|attachments|models|assets|backups|revisions|installations|secrets)(?:[/\\]|$)/;
const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';
async function fileDigest(file: string) {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest("hex");
}
function relocateDatabase(file: string, source: string, target: string) {
  const db = new Database(file);
  try {
    db.transaction(() => {
      const tables = db.prepare("PRAGMA table_list").all() as {
        name: string;
        type: string;
        wr: number;
      }[];
      for (const table of tables) {
        if (
          table.type !== "table" ||
          table.name.startsWith("sqlite_") ||
          table.wr
        )
          continue;
        const columns = db
          .prepare(`PRAGMA table_info(${quote(table.name)})`)
          .all() as { name: string; type: string }[];
        const text = columns.filter((column) =>
          /TEXT|CHAR|CLOB|JSON/i.test(column.type),
        );
        if (!text.length) continue;
        for (const row of db
          .prepare(
            `SELECT rowid AS __location_rowid__, * FROM ${quote(table.name)}`,
          )
          .all() as Record<string, unknown>[]) {
          for (const column of text) {
            const original = row[column.name];
            if (typeof original !== "string") continue;
            let updated: string;
            try {
              const value = JSON.parse(original),
                relocated = relocatePaths(value, source, target);
              updated =
                JSON.stringify(value) === JSON.stringify(relocated)
                  ? original
                  : JSON.stringify(relocated);
            } catch {
              updated = relocatePaths(
                original,
                source,
                target,
                column.name,
              ) as string;
            }
            if (updated !== original)
              db.prepare(
                `UPDATE ${quote(table.name)} SET ${quote(column.name)} = ? WHERE rowid = ?`,
              ).run(updated, row.__location_rowid__);
          }
        }
      }
    })();
    db.pragma("wal_checkpoint(TRUNCATE)");
  } finally {
    db.close();
  }
}

/** Copy after all owners have drained. Commit the bootstrap pointer last; keep the source for recovery. */
export class ProfileRelocation {
  private destination: string | undefined;
  constructor(
    readonly home: string,
    readonly root: string,
    readonly explicit = false,
  ) {}
  async request(path: string | null) {
    if (this.explicit)
      throw new Error(
        "This directory is selected by launch options; restart without --user-dir to change it here",
      );
    const target = resolve(path ?? join(this.home, ".yomni"));
    if (target === this.root) return false;
    assertInstalledProfileLocation(this.home, target);
    await mkdir(target, { recursive: true });
    const canonical = await realpath(target);
    const source = await realpath(this.root);
    if (inside(source, canonical) || inside(canonical, source))
      throw new Error(
        "Choose an empty directory outside the current data directory",
      );
    if ((await readdir(canonical)).length)
      throw new Error("Choose an empty directory");
    await assertNoWorktrees(source);
    this.destination = canonical;
    return true;
  }
  get pending() {
    return !!this.destination;
  }
  async prepareRestart() {
    if (!this.destination) return false;
    assertInstalledProfileLocation(this.home, this.destination);
    const file = join(this.home, ".yomni-relocation.json"),
      temporary = file + "." + randomUUID() + ".tmp";
    try {
      await writeFile(
        temporary,
        JSON.stringify({ source: this.root, destination: this.destination }),
        { flag: "wx" },
      );
      await rename(temporary, file);
    } finally {
      await unlink(temporary).catch(() => {});
    }
    return true;
  }
  async finish() {
    const target = this.destination;
    if (!target) return false;
    assertInstalledProfileLocation(this.home, target);
    if ((await readdir(target)).length)
      throw new Error("Destination changed; original data was kept");
    const source = await realpath(this.root);
    await assertNoWorktrees(source);
    const files: string[] = [];
    const copy = async (from: string) => {
      const part = relative(source, from);
      // Local terminal connections are bound to the original data root.
      if (part === join("processes", "retained-pty")) return;
      if (
        /^(?:runtime[/\\]electron[/\\])?(?:SingletonLock|SingletonSocket|SingletonCookie|lockfile)$/.test(
          part,
        )
      )
        return;
      const to = join(target, part),
        info = await lstat(from);
      if (info.isSymbolicLink()) {
        const link = resolve(dirname(from), await readlink(from));
        await symlink(
          inside(source, link) ? join(target, relative(source, link)) : link,
          to,
          process.platform === "win32" ? "junction" : undefined,
        );
      } else if (info.isDirectory()) {
        await mkdir(to, { recursive: true });
        for (const name of await readdir(from)) await copy(join(from, name));
      } else if (info.isFile()) {
        await cp(from, to, {
          errorOnExist: true,
          force: false,
          preserveTimestamps: true,
        });
        if ((await fileDigest(from)) !== (await fileDigest(to)))
          throw new Error("Storage copy verification failed");
        files.push(to);
      }
    };
    await copy(source);
    for (const file of files) {
      const part = relative(target, file);
      if (opaque.test(part) || part.startsWith("runtime" + sep)) continue;
      if (/\.(?:db|sqlite|sqlite3)$/.test(file)) {
        relocateDatabase(file, source, target);
        continue;
      }
      if (!/\.(?:json|ya?ml)$/.test(file)) continue;
      const original = await readFile(file, "utf8");
      const yaml = /\.ya?ml$/.test(file);
      const value = yaml ? parse(original) : JSON.parse(original);
      const updated = relocatePaths(value, source, target);
      if (JSON.stringify(updated) !== JSON.stringify(value))
        await writeFile(
          file,
          yaml ? stringify(updated) : JSON.stringify(updated, null, 2),
        );
    }
    const pointer = join(this.home, ".yomni-location.json"),
      temporary = pointer + "." + randomUUID() + ".tmp";
    try {
      await writeFile(temporary, JSON.stringify({ path: target }), {
        flag: "wx",
      });
      await rename(temporary, pointer);
    } finally {
      await unlink(temporary).catch(() => {});
    }
    this.destination = undefined;
    return true;
  }
}

/** Runs before Chromium opens any profile files in the next process. */
export async function completeProfileRelocation(home: string) {
  const file = join(home, ".yomni-relocation.json");
  if (!existsSync(file)) return;
  try {
    const plan = JSON.parse(await readFile(file, "utf8"));
    if (
      typeof plan.source !== "string" ||
      typeof plan.destination !== "string" ||
      !isAbsolute(plan.source) ||
      !isAbsolute(plan.destination) ||
      resolve(plan.source) !== profileLocation(home)
    )
      throw new Error("Storage relocation request changed");
    const relocation = new ProfileRelocation(home, plan.source);
    await relocation.request(plan.destination);
    await relocation.finish();
  } finally {
    await unlink(file);
  }
}
