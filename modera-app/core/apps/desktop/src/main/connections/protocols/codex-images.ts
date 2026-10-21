import { open } from "@modera/plugin-sdk/workspace-fs";
import { isAbsolute, relative } from "@modera/plugin-sdk/workspace-path";
import type { AgentEvent, ModelRequest } from "@modera/contracts";
import { readExactFile } from "../../infrastructure/read-exact-file";
import {
  imageReferencePath,
  imageType,
  saveImageArtifact,
} from "../../infrastructure/image-artifacts";
import type { ThreadBinding } from "../adapter";

type ExternalTool = Extract<AgentEvent, { type: "external-tool" }>;
interface ImageItem {
  status?: string;
  result?: unknown;
  savedPath?: unknown;
  revisedPrompt?: unknown;
  failure?: { type?: string } | null;
}
const MAX_BYTES = 25 * 1024 * 1024;
const artifactPath = /^generated-images\/[0-9a-f-]{36}\/image\.(png|jpg)$/;
const decodeImage = async (bytes: Buffer) => {
  const { nativeImage } = await import("electron");
  return !nativeImage.createFromBuffer(bytes).isEmpty();
};

async function readProjectImage(workspace: string, path: string) {
  const target = await imageReferencePath(workspace, path);
  const handle = await open(target, "r");
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_BYTES)
      throw new Error("IMAGE_REFERENCE_INVALID");
    const bytes = await readExactFile(
      handle,
      info.size,
      "IMAGE_REFERENCE_CHANGED",
    );
    imageType(bytes);
    return { path: target, bytes };
  } finally {
    await handle.close();
  }
}

/** Import only completed CLI images, never raw base64 into text history. No API calls. */
export async function completeCodexImage(
  event: ExternalTool,
  item: ImageItem,
  request: ModelRequest,
  model: string,
  decode: (bytes: Buffer) => Promise<boolean> = decodeImage,
): Promise<ExternalTool> {
  if (event.status === "failed" || item.failure)
    return {
      ...event,
      status: "failed",
      output:
        item.failure?.type === "usageLimitExceeded"
          ? "CODEX_IMAGE_USAGE_LIMIT: check the Codex account usage limit / Codex 生图额度不足"
          : "CODEX_IMAGE_GENERATION_FAILED: CLI did not produce an image / Codex 生图失败",
    };
  try {
    request.signal.throwIfAborted();
    if (!request.workspacePath) throw new Error("IMAGE_PROJECT_REQUIRED");
    let bytes: Buffer;
    if (typeof item.result === "string" && item.result.length) {
      const base64 = item.result.replace(/^data:image\/(png|jpeg);base64,/, "");
      if (base64.length > 35_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64))
        throw new Error("IMAGE_RESPONSE_INVALID");
      bytes = Buffer.from(base64, "base64");
    } else if (typeof item.savedPath === "string") {
      const path = isAbsolute(item.savedPath)
        ? relative(request.workspacePath, item.savedPath)
        : item.savedPath;
      bytes = (await readProjectImage(request.workspacePath, path)).bytes;
    } else throw new Error("IMAGE_RESPONSE_INVALID");
    imageType(bytes);
    if (!(await decode(bytes))) throw new Error("IMAGE_RESPONSE_INVALID");
    const artifact = await saveImageArtifact(
      bytes,
      request.workspacePath,
      {
        provider: "codex-cli",
        model,
        cliItemId: event.id,
        ...(typeof item.revisedPrompt === "string"
          ? { revisedPrompt: item.revisedPrompt.slice(0, 32000) }
          : {}),
      },
      request.signal,
      request.sessionId,
    );
    const { images, ...metadata } = artifact;
    return {
      ...event,
      status: "completed",
      output: JSON.stringify({ ...metadata, provider: "codex-cli", model }),
      images,
    };
  } catch {
    request.signal.throwIfAborted();
    return {
      ...event,
      status: "failed",
      output:
        "CODEX_IMAGE_IMPORT_FAILED: missing, invalid or inaccessible image; no automatic retry / 图片缺失、格式无效或文件无法读取，请勿盲目重试",
    };
  }
}

/** Re-edit only artifacts present in this conversation and explicitly referenced in new user input. */
export async function codexGeneratedReferences(
  request: ModelRequest,
  binding?: ThreadBinding,
) {
  if (!request.workspacePath) return [];
  const index = binding
    ? request.messages.findIndex(
        (message) => message.id === binding.lastMessageId,
      )
    : -1;
  const text = request.messages
    .slice(index + 1)
    .filter((message) => message.role === "user")
    .map((message) => message.content)
    .join("\n");
  const paths = new Set<string>();
  for (const message of request.messages) {
    if (
      message.role !== "tool" ||
      message.outcome === "failed" ||
      !message.images?.length
    )
      continue;
    let value: unknown;
    try {
      value = JSON.parse(message.content);
    } catch {
      continue;
    }
    if (
      !value ||
      typeof value !== "object" ||
      !("kind" in value) ||
      value.kind !== "generated-image" ||
      !("path" in value) ||
      typeof value.path !== "string" ||
      !(artifactPath.test(value.path) || isAbsolute(value.path))
    )
      continue;
    if (text.includes(value.path)) paths.add(value.path);
  }
  if (paths.size > 8)
    throw new Error("IMAGE_REFERENCE_LIMIT: choose at most 8 generated images");
  const images = [];
  for (const path of paths) {
    request.signal.throwIfAborted();
    images.push(await readProjectImage(request.workspacePath, path));
  }
  return images.map((image) => ({ path: image.path }));
}
