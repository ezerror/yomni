import { randomUUID, createHash } from "node:crypto";
import {
  lstat,
  realpath,
  mkdir,
  writeFile,
  rm,
  rmdir,
  open,
  readFile,
} from "@modera/plugin-sdk/workspace-fs";
import {
  join,
  isAbsolute,
  relative,
  resolve,
  isRemotePath,
} from "@modera/plugin-sdk/workspace-path";

let artifactRoot: string | undefined;
/** Uses the resolved userData path, including MODERA_DATA_DIR. */
export function configureImageArtifacts(userData: string) {
  artifactRoot = join(userData, "image-outputs");
}
export function imageOutputRoot() {
  if (!artifactRoot) throw new Error("IMAGE_STORAGE_NOT_CONFIGURED");
  return artifactRoot;
}

const MAX_BYTES = 25 * 1024 * 1024;
export async function imagePath(
  workspace: string,
  path: string,
  directory = false,
) {
  if (
    typeof path !== "string" ||
    !path ||
    isAbsolute(path) ||
    path.length > 2000
  )
    throw new Error("IMAGE_PATH_INVALID");
  const parts = path.split(/[\\/]/);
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
    throw new Error("IMAGE_PATH_INVALID");
  let target = await realpath(workspace);
  for (let i = 0; i < parts.length; i++) {
    target = join(target, parts[i]!);
    const info = await lstat(target);
    if (
      info.isSymbolicLink() ||
      (i < parts.length - 1 || directory ? !info.isDirectory() : !info.isFile())
    )
      throw new Error("IMAGE_PATH_UNSAFE");
  }
  return target;
}

export function imageType(
  bytes: Buffer,
): "image/png" | "image/jpeg" | "image/webp" {
  if (bytes.length < 12 || bytes.length > MAX_BYTES)
    throw new Error("IMAGE_BYTES_INVALID");
  if (
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)
    return "image/jpeg";
  if (
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  )
    return "image/webp";
  throw new Error("IMAGE_BYTES_INVALID");
}

/** Provider-neutral durable artifact. Callers validate actual decoding first. */
export async function saveImageArtifact(
  bytes: Buffer,
  workspace: string,
  metadata: Record<string, unknown>,
  signal: AbortSignal,
  sessionId?: string,
) {
  const mimeType = imageType(bytes);
  if (mimeType === "image/webp")
    throw new Error("IMAGE_OUTPUT_FORMAT_UNSUPPORTED");
  signal.throwIfAborted();
  const parent = await prepareImageOutput(workspace, sessionId);
  const id = randomUUID();
  const directory = join(parent, id);
  await mkdir(directory);
  const filename = mimeType === "image/jpeg" ? "image.jpg" : "image.png";
  const path = join(directory, filename);
  try {
    await writeFile(join(directory, filename), bytes, { flag: "wx" });
    await writeFile(
      join(directory, "metadata.json"),
      JSON.stringify(
        {
          ...metadata,
          createdAt: new Date().toISOString(),
        },
        null,
        2,
      ),
      { flag: "wx" },
    );
    signal.throwIfAborted();
  } catch (error) {
    await Promise.all(
      [filename, "metadata.json"].map((name) =>
        rm(join(directory, name), { force: true }),
      ),
    );
    await rmdir(directory);
    throw error;
  }
  return {
    kind: "generated-image",
    path,
    images: [{ mimeType, data: bytes.toString("base64") }],
  };
}

/** Caller-supplied absolute paths can only refer to artifacts from the bound conversation. */
export async function assertImageReferenceScope(
  path: string,
  sessionId: string,
  owner?: string,
  workspace?: string,
) {
  if (
    isRemotePath(path) ||
    (workspace && isRemotePath(workspace) && path.startsWith("/"))
  )
    return;
  if (!isAbsolute(path)) return;
  const root = await realpath(imageOutputRoot());
  const target = await realpath(path);
  const parts = relative(root, target).split(/[\\/]/);
  const scope = createHash("sha256")
    .update(sessionId)
    .digest("hex")
    .slice(0, 16);
  if (parts.length !== 3 || parts[0] !== scope)
    throw new Error("Image resource outside conversation");
  const metadata = JSON.parse(
    await readFile(join(root, parts[0]!, parts[1]!, "metadata.json"), "utf8"),
  );
  if (metadata.owner && metadata.owner !== owner)
    throw new Error("Image resource belongs to another plugin");
}

/** Only host-created leaf files are removed; never recursively delete a caller path. */
export async function discardImageArtifact(path: string) {
  const target = await imageReferencePath(imageOutputRoot(), path);
  const directory = join(target, "..");
  await rm(target, { force: true });
  await rm(join(directory, "metadata.json"), { force: true });
  await rmdir(directory);
}

/** Absolute references are confined to host-managed outputs. */
export async function imageReferencePath(workspace: string, path: string) {
  if (!isAbsolute(path)) return imagePath(workspace, path);
  if (isRemotePath(workspace)) {
    // Host-managed outputs stay local even while the conversation is remote.
    const hostRelative = isRemotePath(path)
      ? ".."
      : relative(resolve(imageOutputRoot()), resolve(path));
    const hostOutput =
      !!hostRelative &&
      hostRelative !== ".." &&
      !hostRelative.startsWith("../") &&
      !hostRelative.startsWith("..\\") &&
      !isAbsolute(hostRelative);
    if (!hostOutput) {
      if (!isRemotePath(path) && !path.startsWith("/"))
        throw new Error("IMAGE_PATH_INVALID");
      const target = isRemotePath(path) ? path : resolve(workspace, path);
      const rel = relative(workspace, target);
      if (!rel || rel === ".." || rel.startsWith("../") || isAbsolute(rel))
        throw new Error("IMAGE_PATH_INVALID");
      return imagePath(workspace, rel);
    }
  }
  const root = await realpath(imageOutputRoot());
  const target = await realpath(path);
  const rel = relative(root, target);
  if (!rel || rel.startsWith("..") || isAbsolute(rel))
    throw new Error("IMAGE_PATH_INVALID");
  return imagePath(root, rel);
}

export async function prepareImageOutput(
  workspace: string,
  sessionId?: string,
) {
  const outputRoot = imageOutputRoot();
  const userData = await realpath(join(outputRoot, ".."));
  await mkdir(outputRoot).catch((error) => {
    if (error.code !== "EEXIST") throw error;
  });
  await imagePath(userData, "image-outputs", true);
  const task = createHash("sha256")
    .update(sessionId ?? (await realpath(workspace)))
    .digest("hex")
    .slice(0, 16);
  const parent = join(outputRoot, task);
  await mkdir(parent).catch((error) => {
    if (error.code !== "EEXIST") throw error;
  });
  await imagePath(userData, `image-outputs/${task}`, true);
  return parent;
}
