import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, lstat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Script } from "node:vm";
import { parsePluginNpmPackage, parsePluginPackage } from "@anypal/plugin-host";
import { transform } from "esbuild";
import { writeJson } from "../infrastructure/atomic-json";

import type { PluginRevision, RevisionFiles } from "@anypal/contracts";
export type { PluginRevision, RevisionFiles } from "@anypal/contracts";

/** Expected revision-state failures, independent of Electron transport. */
export class RevisionError extends Error {
  constructor(
    readonly code: "NOT_FOUND" | "INVALID_STATE" | "CONFLICT",
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "RevisionError";
  }
}

/** Supplied by the host, never by the candidate. Must not evaluate candidate code. */
export type RevisionBuilder = (
  sources: RevisionFiles,
) => Promise<RevisionFiles>;

export function revisionPackage(files: RevisionFiles) {
  const raw = JSON.parse(files["package.json"] ?? "null");
  const pkg = parsePluginNpmPackage(raw);
  return parsePluginPackage(
    raw,
    JSON.parse(files[pkg.pal.manifest.slice(2)] ?? "null"),
  );
}

const maxFiles = 512;
const maxBytes = 8 * 1024 * 1024;
function safePath(path: string): void {
  if (
    path.length > 240 ||
    path
      .split("/")
      .some(
        (part) =>
          !part ||
          part === "." ||
          part === ".." ||
          /[\\:<>"|?*\x00-\x1f]/.test(part) ||
          /[. ]$/.test(part) ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
      )
  )
    throw new Error("Invalid revision file path: " + path);
}
function checkedFiles(files: RevisionFiles): Record<string, string> {
  const entries = Object.entries(files).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  if (!entries.length || entries.length > maxFiles)
    throw new Error("Revision file count exceeded");
  let bytes = 0;
  const paths = new Set<string>();
  for (const [path, content] of entries) {
    safePath(path);
    if (typeof content !== "string")
      throw new Error("Revision files must be text");
    if (Buffer.from(content, "utf8").toString("utf8") !== content)
      throw new Error("Revision text must round-trip through UTF-8");
    const folded = path.toLowerCase();
    if (paths.has(folded)) throw new Error("Case-colliding revision paths");
    paths.add(folded);
    bytes += Buffer.byteLength(content);
    if (bytes > maxBytes) throw new Error("Revision byte limit exceeded");
  }
  for (const path of paths) {
    const parts = path.split("/");
    for (let n = 1; n < parts.length; n++)
      if (paths.has(parts.slice(0, n).join("/")))
        throw new Error("File/directory path collision");
  }
  return Object.fromEntries(entries);
}
export function revisionDigest(files: RevisionFiles): string {
  return createHash("sha256")
    .update(JSON.stringify(checkedFiles(files)))
    .digest("hex");
}
async function saveFiles(root: string, files: RevisionFiles): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, { flag: "wx" });
  }
}
export async function readRevisionFiles(root: string): Promise<RevisionFiles> {
  const files: Record<string, string> = Object.create(null);
  let entries = 0;
  let bytes = 0;
  async function walk(path: string): Promise<void> {
    const target = path ? join(root, path) : root;
    const stat = await lstat(target);
    if (stat.isSymbolicLink()) throw new Error("Revision links are forbidden");
    if (++entries > maxFiles * 16)
      throw new Error("Revision tree limit exceeded");
    if (stat.isDirectory()) {
      for (const entry of await readdir(target)) {
        const child = path ? `${path}/${entry}` : entry;
        safePath(child);
        await walk(child);
      }
    } else if (stat.isFile()) {
      bytes += stat.size;
      if (bytes > maxBytes || Object.keys(files).length >= maxFiles)
        throw new Error("Revision size limit exceeded");
      files[path] = new TextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: true,
      }).decode(await readFile(target));
    } else throw new Error("Unsupported revision file");
  }
  await walk("");
  return checkedFiles(files);
}

/**
 * Append-only candidates. No installation, grants or candidate code execution.
 * Digests detect accidental edits; they are not signatures or a hostile-user sandbox.
 */
export class PluginRevisionStore {
  constructor(private readonly root: string) {}
  async sources(id: string): Promise<RevisionFiles> {
    const record = await this.get(id);
    const files = await readRevisionFiles(join(this.directory(id), "source"));
    if (revisionDigest(files) !== record.sourceDigest)
      throw new Error("Revision source content changed");
    return files;
  }

  async createPreview(id: string) {
    const artifact = await this.verifiedArtifact(id);
    const revision = await this.get(id);
    const preview: import("@anypal/contracts").RevisionPreview = {
      id: randomUUID(),
      revisionId: id,
      artifactDigest: revision.artifactDigest!,
      createdAt: new Date().toISOString(),
      status: "running",
    };
    const directory = join(this.directory(id), "previews", preview.id);
    await mkdir(join(directory, "storage"), { recursive: true });
    await writeJson(join(directory, "result.json"), preview);
    return { preview, directory, artifact };
  }

  async finishPreview(
    preview: import("@anypal/contracts").RevisionPreview,
  ): Promise<void> {
    this.directory(preview.id); // Same UUID/path validation as revision IDs.
    await writeJson(
      join(
        this.directory(preview.revisionId),
        "previews",
        preview.id,
        "result.json",
      ),
      preview,
    );
  }

  async previews(
    id: string,
  ): Promise<import("@anypal/contracts").RevisionPreview[]> {
    // An absent candidate is not an empty preview history.
    await this.get(id);
    const root = join(this.directory(id), "previews");
    let names: string[];
    try {
      names = await readdir(root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const results = [];
    for (const name of names) {
      this.directory(name);
      results.push(
        JSON.parse(
          await readFile(join(root, name, "result.json"), "utf8"),
        ) as import("@anypal/contracts").RevisionPreview,
      );
    }
    return results
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 100);
  }

  private directory(id: string): string {
    if (
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
        id,
      )
    )
      throw new Error("Invalid revision id");
    return join(this.root, id);
  }

  async get(id: string): Promise<PluginRevision> {
    let contents: string;
    try {
      contents = await readFile(
        join(this.directory(id), "revision.json"),
        "utf8",
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        throw new RevisionError("NOT_FOUND", "Revision not found", false);
      throw error;
    }
    const record = JSON.parse(contents) as PluginRevision;
    if (record.id !== id || record.schemaVersion !== 1)
      throw new Error("Invalid revision record");
    return record;
  }

  async list(pluginId: string): Promise<PluginRevision[]> {
    let names: string[];
    try {
      names = await readdir(this.root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const records: PluginRevision[] = [];
    for (const name of names) {
      if (!/^[a-f0-9-]{36}$/.test(name)) continue;
      try {
        const record = await this.get(name);
        if (record.pluginId === pluginId) records.push(record);
      } catch (error) {
        // A process may exit after allocating a directory but before its first record.
        if (!(error instanceof RevisionError && error.code === "NOT_FOUND"))
          throw error;
      }
    }
    return records.sort(
      (a, b) =>
        a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
    );
  }

  async prepare(
    input: { sources: RevisionFiles; parent?: string },
    build: RevisionBuilder,
  ): Promise<PluginRevision> {
    const sources = checkedFiles(input.sources);
    const description = revisionPackage(sources);
    const { manifest } = description;
    if (manifest.kind === "skill")
      throw new Error("Executable plugin candidate required");
    if (input.parent && (await this.get(input.parent)).pluginId !== manifest.id)
      throw new RevisionError(
        "INVALID_STATE",
        "Parent revision belongs to another plugin",
        false,
      );
    const id = randomUUID();
    const directory = this.directory(id);
    await mkdir(this.root, { recursive: true });
    await mkdir(directory);
    const record: PluginRevision = {
      schemaVersion: 1,
      id,
      pluginId: manifest.id,
      ...(input.parent ? { parent: input.parent } : {}),
      createdAt: new Date().toISOString(),
      sourceDigest: revisionDigest(sources),
      status: "prepared",
      checks: [],
    };
    await saveFiles(join(directory, "source"), sources);
    await writeJson(join(directory, "revision.json"), record);
    try {
      const artifacts = checkedFiles(
        await build(Object.freeze({ ...sources })),
      );
      await saveFiles(join(directory, "artifact"), artifacts);
      record.artifactDigest = revisionDigest(artifacts);
      record.checks.push({ name: "build", passed: true });
      const builtPackage = revisionPackage(artifacts);
      const built = builtPackage.manifest;
      if (
        JSON.stringify(built) !== JSON.stringify(manifest) ||
        artifacts["package.json"] !== sources["package.json"]
      )
        throw new Error("Build changed the manifest");
      const main = built.main.replace(/^\.\//, "");
      if (!/\.(?:js|mjs|cjs)$/.test(main) || artifacts[main] === undefined)
        throw new Error("Compiled JavaScript entry required");
      // Parse as a CommonJS wrapper, without evaluating any candidate code.
      const entry = artifacts[main]!.replace(/^\uFEFF/, "").replace(
        /^#![^\r\n]*/,
        "",
      );
      if (
        main.endsWith(".cjs") ||
        (main.endsWith(".js") && builtPackage.package.type === "commonjs")
      )
        new Script(
          `(function(exports,require,module,__filename,__dirname){\n${entry}\n})`,
        );
      else
        await transform(entry, {
          loader: "js",
          format: "esm",
          target: "node22",
        });
      record.manifest = built;
      record.checks.push({ name: "manifest-and-entry-syntax", passed: true });
      record.status = "validated";
    } catch (error) {
      record.status = "failed";
      record.checks.push({
        name: "candidate-validation",
        passed: false,
        detail: String(error).slice(0, 4000),
      });
    }
    await writeJson(join(directory, "revision.json"), record);
    return record;
  }

  /** Always verify again before handing a candidate to the installation layer. */
  async verifiedArtifact(id: string): Promise<string> {
    const record = await this.get(id);
    if (record.status !== "validated" || !record.artifactDigest)
      throw new RevisionError(
        "INVALID_STATE",
        "Candidate is not validated",
        false,
      );
    const directory = this.directory(id);
    if (
      revisionDigest(await readRevisionFiles(join(directory, "source"))) !==
        record.sourceDigest ||
      revisionDigest(await readRevisionFiles(join(directory, "artifact"))) !==
        record.artifactDigest
    )
      throw new RevisionError(
        "CONFLICT",
        "Revision content changed after validation",
        false,
      );
    return join(directory, "artifact");
  }
}
