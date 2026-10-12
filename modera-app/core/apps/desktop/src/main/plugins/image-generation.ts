import { randomUUID, createHash } from "node:crypto";
import {
  lstat,
  realpath,
  mkdir,
  writeFile,
  rm,
  rmdir,
  open,
} from "@modera/plugin-sdk/workspace-fs";
import {
  join,
  isAbsolute,
  relative,
  resolve,
  isRemotePath,
} from "@modera/plugin-sdk/workspace-path";
import type { ToolContext } from "@modera/contracts";
import { readExactFile } from "../infrastructure/read-exact-file";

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
export interface ImageRequest {
  provider?: string;
  connectionId?: string;
  cliModel?: string;
  prompt: string;
  model: string;
  size?: string;
  quality?: string;
  references?: readonly string[];
}

/** Deliberately narrow first-version model/parameter contract. */
export function validateImageRequest(input: ImageRequest) {
  if (
    !input ||
    typeof input.prompt !== "string" ||
    !input.prompt.trim() ||
    input.prompt.length > 32000
  )
    throw new Error("IMAGE_PROMPT_INVALID");
  if (
    ![
      "gpt-image-1",
      "gpt-image-1-mini",
      "gpt-image-1.5",
      "chatgpt-image-latest",
    ].includes(input.model)
  )
    throw new Error(
      "IMAGE_MODEL_UNSUPPORTED: choose a supported GPT Image model in settings",
    );
  if (
    input.size &&
    !["auto", "1024x1024", "1536x1024", "1024x1536"].includes(input.size)
  )
    throw new Error("IMAGE_SIZE_UNSUPPORTED");
  if (
    input.quality &&
    !["auto", "low", "medium", "high"].includes(input.quality)
  )
    throw new Error("IMAGE_QUALITY_UNSUPPORTED");
  if (
    input.references &&
    (!Array.isArray(input.references) || input.references.length > 8)
  )
    throw new Error("IMAGE_REFERENCE_LIMIT: at most 8 project images");
}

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

async function boundedResponse(response: Response) {
  if (!response.body) throw new Error("IMAGE_RESPONSE_INVALID");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      total += item.value.length;
      if (total > MAX_BYTES * 1.4) throw new Error("IMAGE_RESPONSE_TOO_LARGE");
      chunks.push(item.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("IMAGE_RESPONSE_INVALID");
    return parsed as {
      data?: { b64_json?: string }[];
    };
  } catch {
    throw new Error("IMAGE_RESPONSE_INVALID");
  }
}

export async function generateImage(
  input: ImageRequest,
  context: ToolContext,
  key: string,
  fetcher: typeof fetch = fetch,
  decode?: (bytes: Buffer) => Promise<boolean>,
  attachment?: (id: string, context: ToolContext) => Promise<Buffer>,
) {
  validateImageRequest(input);
  if (!context.workspacePath) throw new Error("IMAGE_PROJECT_REQUIRED");
  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(180000)]);
  signal.throwIfAborted();
  const root = await realpath(context.workspacePath);
  await prepareImageOutput(root, context.sessionId);
  const references = [];
  for (const path of input.references ?? []) {
    signal.throwIfAborted();
    if (typeof path === "string" && path.startsWith("attachment:")) {
      if (!attachment || !/^attachment:[0-9a-f-]{36}$/.test(path))
        throw new Error("IMAGE_ATTACHMENT_UNAVAILABLE");
      const bytes = await attachment(path.slice(11), context);
      const type = imageType(bytes);
      if (decode && !(await decode(bytes)))
        throw new Error("IMAGE_REFERENCE_INVALID");
      references.push({ bytes, type });
      continue;
    }
    const target = await imageReferencePath(context.workspacePath, path);
    const handle = await open(target, "r");
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > MAX_BYTES)
        throw new Error("IMAGE_REFERENCE_TOO_LARGE");
      const bytes = await readExactFile(
        handle,
        info.size,
        "IMAGE_REFERENCE_CHANGED",
      );
      const type = imageType(bytes);
      if (decode && !(await decode(bytes)))
        throw new Error("IMAGE_REFERENCE_INVALID");
      references.push({ bytes, type });
    } finally {
      await handle.close();
    }
  }
  const parameters = {
    model: input.model,
    prompt: input.prompt,
    n: 1,
    size: input.size ?? "auto",
    quality: input.quality ?? "auto",
    output_format: "png",
  };
  let body: BodyInit;
  const headers: Record<string, string> = { Authorization: `Bearer ${key}` };
  if (references.length) {
    const form = new FormData();
    for (const [name, value] of Object.entries(parameters))
      form.set(name, String(value));
    for (const ref of references)
      form.append(
        "image[]",
        new Blob([new Uint8Array(ref.bytes)], { type: ref.type }),
        `reference.${ref.type.split("/")[1]}`,
      );
    body = form;
  } else {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(parameters);
  }
  let response: Response;
  try {
    response = await fetcher(
      `https://api.openai.com/v1/images/${references.length ? "edits" : "generations"}`,
      { method: "POST", headers, body, signal, redirect: "error" },
    );
  } catch {
    if (signal.aborted)
      throw new Error(
        context.signal.aborted
          ? "IMAGE_CANCELLED"
          : "IMAGE_TIMEOUT: request may have been billed; do not automatically retry",
      );
    throw new Error(
      "IMAGE_NETWORK_FAILED: check proxy and connection; do not automatically retry",
    );
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(
      response.status === 401 || response.status === 403
        ? "IMAGE_AUTH_FAILED: update OpenAI credentials in Image generation settings"
        : response.status === 429
          ? "IMAGE_QUOTA_OR_RATE_LIMIT: check OpenAI quota"
          : response.status === 404
            ? "IMAGE_MODEL_UNAVAILABLE"
            : `IMAGE_API_FAILED: HTTP ${response.status}`,
    );
  }
  const result = await boundedResponse(response);
  const base64 =
    result.data?.length === 1 ? result.data[0]?.b64_json : undefined;
  if (
    typeof base64 !== "string" ||
    !base64.length ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)
  )
    throw new Error("IMAGE_RESPONSE_INVALID");
  const bytes = Buffer.from(base64, "base64");
  if (imageType(bytes) !== "image/png" || (decode && !(await decode(bytes))))
    throw new Error("IMAGE_RESPONSE_INVALID");
  return {
    ...(await saveImageArtifact(
      bytes,
      root,
      { provider: "openai", ...parameters, references: input.references ?? [] },
      signal,
      context.sessionId,
    )),
    model: input.model,
  };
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

async function prepareImageOutput(workspace: string, sessionId?: string) {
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
