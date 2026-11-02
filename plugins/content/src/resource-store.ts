import { randomUUID, createHash } from "node:crypto";
import {
  mkdir,
  readFile,
  writeFile,
  rm,
  rmdir,
  lstat,
  realpath,
  open,
} from "node:fs/promises";
import { join, relative, isAbsolute, dirname, basename } from "node:path";
import type {
  ResourceContentInput,
  ResourceContentBytes,
  ResourceContentReceipt,
} from "@anypal/contracts/resource-content";

export interface ResourceScope {
  readonly projectId?: string;
  readonly sessionId: string;
}
const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return (
    !!rel &&
    !isAbsolute(rel) &&
    rel !== ".." &&
    !rel.startsWith("../") &&
    !rel.startsWith("..\\")
  );
};
const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Immutable generated content. The producer and conversation scope are persisted with each version. */
export class ResourceStore {
  constructor(private readonly root: string) {}
  owns(path: string): boolean {
    return isAbsolute(path) && inside(this.root, path);
  }
  async prepare(owner: string, scope: ResourceScope): Promise<string> {
    const directory = join(
      this.root,
      digest([owner, scope.projectId ?? null, scope.sessionId]),
    );
    await mkdir(directory, { recursive: true });
    const actual = await realpath(directory);
    if (
      !(await lstat(directory)).isDirectory() ||
      (await lstat(directory)).isSymbolicLink() ||
      !inside(await realpath(this.root), actual)
    )
      throw new Error("Resource directory unavailable");
    return actual;
  }
  async save(
    owner: string,
    scope: ResourceScope,
    input: ResourceContentInput,
    signal: AbortSignal,
  ): Promise<ResourceContentReceipt> {
    signal.throwIfAborted();
    if (
      !/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(input.name) ||
      /[. ]$/.test(input.name) ||
      /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(input.name) ||
      input.name.toLowerCase() === "metadata.json"
    )
      throw new Error("Choose a valid resource filename");
    if (!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(input.mimeType))
      throw new Error("Choose a valid resource media type");
    if (!input.data || !/^[A-Za-z0-9+/]+={0,2}$/.test(input.data))
      throw new Error("Resource bytes invalid");
    const bytes = Buffer.from(input.data, "base64");
    if (!bytes.length) throw new Error("Resource bytes invalid");
    const metadata = JSON.stringify({
      ...input.metadata,
      owner,
      ...scope,
      name: input.name,
      mimeType: input.mimeType,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      createdAt: new Date().toISOString(),
    });
    const directory = join(await this.prepare(owner, scope), randomUUID()),
      path = join(directory, input.name);
    await mkdir(directory);
    try {
      await writeFile(path, bytes, { flag: "wx" });
      await writeFile(join(directory, "metadata.json"), metadata, {
        flag: "wx",
      });
      signal.throwIfAborted();
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
    return { kind: "resource", path, mimeType: input.mimeType };
  }
  private async reference(path: string, scope: ResourceScope, owner?: string) {
    if (!this.owns(path)) return null;
    const root = await realpath(this.root),
      parts = relative(root, path).split(/[\\/]/);
    if (
      parts.length !== 3 ||
      !/^[a-f0-9]{64}$/.test(parts[0]!) ||
      !/^[a-f0-9-]{36}$/.test(parts[1]!) ||
      parts[2] === "metadata.json"
    )
      throw new Error("Resource outside conversation");
    let current = root;
    for (let index = 0; index < parts.length; index++) {
      current = join(current, parts[index]!);
      const info = await lstat(current);
      if (
        info.isSymbolicLink() ||
        (index < parts.length - 1 ? !info.isDirectory() : !info.isFile())
      )
        throw new Error("Resource unavailable");
    }
    const meta = join(dirname(path), "metadata.json");
    const info = await lstat(meta);
    if (info.isSymbolicLink() || !info.isFile())
      throw new Error("Resource metadata invalid");
    const metadata = JSON.parse(await readFile(meta, "utf8"));
    if (
      metadata.projectId !== scope.projectId ||
      metadata.sessionId !== scope.sessionId ||
      metadata.name !== basename(path) ||
      typeof metadata.owner !== "string" ||
      (owner && metadata.owner !== owner) ||
      parts[0] !==
        digest([metadata.owner, scope.projectId ?? null, scope.sessionId])
    )
      throw new Error("Resource outside conversation");
    return { path, mimeType: String(metadata.mimeType) };
  }
  async read(
    path: string,
    scope: ResourceScope,
    owner?: string,
  ): Promise<ResourceContentBytes | null> {
    const resource = await this.reference(path, scope, owner);
    if (!resource) return null;
    const file = await open(resource.path, "r");
    try {
      const info = await file.stat();
      if (!info.isFile()) throw new Error("Resource unavailable");
      const bytes = await file.readFile();
      if (bytes.byteLength !== info.size)
        throw new Error("Resource changed while reading");
      return { bytes: Uint8Array.from(bytes), mimeType: resource.mimeType };
    } finally {
      await file.close();
    }
  }
  async remove(
    path: string,
    scope: ResourceScope,
    owner: string,
  ): Promise<void> {
    const resource = await this.reference(path, scope, owner);
    if (!resource) throw new Error("Resource outside content storage");
    await rm(path, { force: true });
    await rm(join(dirname(path), "metadata.json"), { force: true });
    await rmdir(dirname(path));
  }
}
