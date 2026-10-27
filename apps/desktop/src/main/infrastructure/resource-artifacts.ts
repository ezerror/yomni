import { randomUUID, createHash } from "node:crypto";
import { mkdir, writeFile, rm, rmdir, readFile } from "node:fs/promises";
import { open, lstat, realpath } from "@anypal/plugin-sdk/workspace-fs";
import {
  join,
  relative,
  isAbsolute,
  isRemotePath,
  resolve,
} from "@anypal/plugin-sdk/workspace-path";
import type { ToolContext } from "@anypal/contracts";
import type { ArtifactDirectories } from "../plugins/files/artifact-directories";
import { readExactFile } from "./read-exact-file";

const MAX_BYTES = 25 * 1024 * 1024;
const MAX_METADATA_BYTES = 512 * 1024;
let directories: ArtifactDirectories;
let storageRoot: string;
export function configureResourceArtifacts(
  root: string,
  manager: ArtifactDirectories,
) {
  storageRoot = root;
  directories = manager;
}
const inside = (root: string, path: string) => {
  if (isRemotePath(root) !== isRemotePath(path)) return false;
  const rel = relative(root, path);
  return (
    !!rel &&
    !isAbsolute(rel) &&
    rel !== ".." &&
    !rel.startsWith("../") &&
    !rel.startsWith("..\\")
  );
};

/** Resolve a regular project file without traversing symlinks or device paths. */
export async function projectResourcePath(workspace: string, path: string) {
  if (
    typeof path !== "string" ||
    !path ||
    path.length > 2000 ||
    isAbsolute(path)
  )
    throw new Error("RESOURCE_PATH_INVALID");
  const parts = path.replace(/^\.\//, "").split(/[\\/]/);
  if (
    parts.some(
      (p) =>
        !p ||
        p === "." ||
        p === ".." ||
        p.toLowerCase() === ".git" ||
        /[:\x00-\x1f<>"|?*]/.test(p) ||
        /[. ]$/.test(p) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p),
    )
  )
    throw new Error("RESOURCE_PATH_INVALID");
  let target = await realpath(workspace);
  for (let i = 0; i < parts.length; i++) {
    target = join(target, parts[i]!);
    const info = await lstat(target);
    if (
      info.isSymbolicLink() ||
      (i < parts.length - 1 ? !info.isDirectory() : !info.isFile())
    )
      throw new Error("RESOURCE_PATH_UNSAFE");
  }
  return target;
}

export async function prepareResourceOutput(
  owner: string,
  context: ToolContext,
) {
  if (!owner || !directories) throw new Error("Resource storage unavailable");
  const directory = await directories.directory(owner, context, context.signal);
  const path = join(directory.path, "resources");
  await mkdir(path).catch((error) => {
    if (error.code !== "EEXIST") throw error;
  });
  const info = await lstat(path);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    !inside(await realpath(directory.path), await realpath(path))
  )
    throw new Error("RESOURCE_PATH_UNSAFE");
  return path;
}

/** Immutable, plugin-owned resources scoped by project and conversation. No media policy. */
export async function saveResourceArtifact(
  owner: string,
  context: ToolContext,
  input: {
    data: string;
    name: string;
    mimeType: string;
    metadata?: Record<string, unknown>;
  },
) {
  context.signal.throwIfAborted();
  if (
    !/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(input.name) ||
    /[. ]$/.test(input.name) ||
    /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(input.name) ||
    input.name.toLowerCase() === "metadata.json"
  )
    throw new Error("RESOURCE_NAME_INVALID");
  if (!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(input.mimeType))
    throw new Error("RESOURCE_TYPE_INVALID");
  if (
    !input.data ||
    input.data.length > 35_000_000 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(input.data)
  )
    throw new Error("RESOURCE_BYTES_INVALID");
  const bytes = Buffer.from(input.data, "base64");
  if (!bytes.length || bytes.length > MAX_BYTES)
    throw new Error("RESOURCE_BYTES_INVALID");
  const metadata = JSON.stringify({
    ...input.metadata,
    owner,
    projectId: context.projectId,
    sessionId: context.sessionId,
    name: input.name,
    mimeType: input.mimeType,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    createdAt: new Date().toISOString(),
  });
  if (Buffer.byteLength(metadata) > MAX_METADATA_BYTES)
    throw new Error("Resource metadata too large");
  const directory = join(
    await prepareResourceOutput(owner, context),
    randomUUID(),
  );
  await mkdir(directory);
  const path = join(directory, input.name);
  try {
    await writeFile(path, bytes, { flag: "wx" });
    await writeFile(join(directory, "metadata.json"), metadata, { flag: "wx" });
    context.signal.throwIfAborted();
  } catch (error) {
    await rm(path, { force: true });
    await rm(join(directory, "metadata.json"), { force: true });
    await rmdir(directory);
    throw error;
  }
  return { kind: "resource", path, mimeType: input.mimeType };
}

/** Absolute paths must belong to the project or a resource in the bound conversation. */
export async function resourceReferencePath(
  path: string,
  context: Pick<ToolContext, "projectId" | "sessionId" | "workspacePath">,
  owner?: string,
) {
  const workspace = context.workspacePath;
  const managed =
    storageRoot &&
    isAbsolute(path) &&
    !isRemotePath(path) &&
    inside(storageRoot, path);
  if (workspace && !managed) {
    const target = isAbsolute(path)
      ? isRemotePath(path)
        ? path
        : resolve(workspace, path)
      : undefined;
    const rel = target ? relative(workspace, target) : path;
    if (!target || inside(workspace, target))
      return projectResourcePath(workspace, rel);
  }
  if (
    !storageRoot ||
    !isAbsolute(path) ||
    isRemotePath(path) ||
    !inside(storageRoot, path)
  )
    throw new Error("RESOURCE_PATH_INVALID");
  const root = await realpath(storageRoot);
  const rel = relative(root, path);
  const parts = rel.split(/[\\/]/);
  // <owner>/artifacts/YYYY/MM/DD/<session>/resources/<uuid>/<name>
  if (
    parts.length !== 9 ||
    parts[1] !== "artifacts" ||
    parts[6] !== "resources" ||
    parts[5] !== context.sessionId ||
    (owner && parts[0] !== owner)
  )
    throw new Error(
      owner && parts[0] !== owner
        ? "Resource belongs to another plugin"
        : "Resource outside conversation",
    );
  const target = await projectResourcePath(root, rel);
  const metaPath = await projectResourcePath(
    root,
    [...parts.slice(0, -1), "metadata.json"].join("/"),
  );
  const info = await lstat(metaPath);
  if (info.size > MAX_METADATA_BYTES)
    throw new Error("Resource metadata invalid");
  const metadata = JSON.parse(await readFile(metaPath, "utf8"));
  if (
    metadata.owner !== parts[0] ||
    metadata.projectId !== context.projectId ||
    metadata.sessionId !== context.sessionId ||
    metadata.name !== parts[8]
  )
    throw new Error("Resource outside conversation");
  return target;
}

export async function readResource(
  path: string,
  context: ToolContext,
  owner?: string,
  attachment?: (id: string, context: ToolContext) => Promise<Buffer>,
) {
  context.signal.throwIfAborted();
  let bytes: Buffer;
  if (path.startsWith("attachment:")) {
    if (!attachment || !/^attachment:[0-9a-f-]{36}$/.test(path))
      throw new Error("Attachment unavailable");
    bytes = await attachment(path.slice(11), context);
  } else {
    const handle = await open(
      await resourceReferencePath(path, context, owner),
      "r",
    );
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > MAX_BYTES)
        throw new Error("Resource too large");
      bytes = await readExactFile(
        handle,
        info.size,
        "Resource changed while reading",
      );
    } finally {
      await handle.close();
    }
  }
  if (bytes.length > MAX_BYTES) throw new Error("Resource too large");
  context.signal.throwIfAborted();
  return bytes;
}

export async function discardResourceArtifact(
  path: string,
  owner: string,
  context: ToolContext,
) {
  const target = await resourceReferencePath(path, context, owner);
  if (!inside(storageRoot, target))
    throw new Error("Resource cleanup outside storage");
  await rm(target, { force: true });
  await rm(join(target, "..", "metadata.json"), { force: true });
  await rmdir(join(target, ".."));
}
