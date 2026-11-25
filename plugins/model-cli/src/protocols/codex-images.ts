import { open } from "node:fs/promises";
import { isAbsolute, relative } from "@yomni/plugin-sdk/workspace-path";
import type { AgentEvent, ModelRequest } from "@yomni/contracts";
import { readExactFile } from "../read-exact-file";
import { projectResourcePath } from "../resource-path";
import { imageType } from "./image-bytes";

type ExternalTool = Extract<AgentEvent, { type: "external-tool" }>;
interface ImageItem {
  status?: string;
  result?: unknown;
  savedPath?: unknown;
  revisedPrompt?: unknown;
  failure?: { type?: string } | null;
}
const MAX_BYTES = 25 * 1024 * 1024;
const decodeImage = async (_bytes: Buffer): Promise<boolean> => {
  throw Object.assign(
    new Error("Enable a platform image decoder to import CLI images"),
    { code: "IMAGE_CODEC_UNAVAILABLE" },
  );
};

async function readProjectImage(workspace: string, path: string) {
  const target = await projectResourcePath(workspace, path);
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
  cliHome?: string,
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
    if (!request.workspacePath && !cliHome)
      throw new Error("IMAGE_PROJECT_REQUIRED");
    let bytes: Buffer;
    const nativePath =
      cliHome &&
      typeof item.savedPath === "string" &&
      isAbsolute(item.savedPath)
        ? relative(cliHome, item.savedPath)
        : undefined;
    if (cliHome && nativePath?.split(/[\\/]/)[0] === "generated_images") {
      bytes = (await readProjectImage(cliHome, nativePath)).bytes;
    } else if (typeof item.result === "string" && item.result.length) {
      const base64 = item.result.replace(/^data:image\/(png|jpeg);base64,/, "");
      if (base64.length > 35_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64))
        throw new Error("IMAGE_RESPONSE_INVALID");
      bytes = Buffer.from(base64, "base64");
    } else if (typeof item.savedPath === "string" && request.workspacePath) {
      const path = isAbsolute(item.savedPath)
        ? relative(request.workspacePath, item.savedPath)
        : item.savedPath;
      bytes = (await readProjectImage(request.workspacePath, path)).bytes;
    } else throw new Error("IMAGE_RESPONSE_INVALID");
    const mimeType = imageType(bytes);
    if (mimeType === "image/webp") throw new Error("IMAGE_RESPONSE_INVALID");
    if (!(await decode(bytes))) throw new Error("IMAGE_RESPONSE_INVALID");
    return {
      ...event,
      status: "completed",
      output: JSON.stringify({
        provider: "codex-cli",
        model,
        cliItemId: event.id,
        ...(typeof item.revisedPrompt === "string"
          ? { revisedPrompt: item.revisedPrompt.slice(0, 32000) }
          : {}),
      }),
      images: [{ mimeType, data: bytes.toString("base64") }],
    };
  } catch (error) {
    request.signal.throwIfAborted();
    return {
      ...event,
      status: "failed",
      output:
        (error as { code?: string })?.code === "IMAGE_CODEC_UNAVAILABLE"
          ? "Enable an image decoder provider to import generated images. This task will not automatically retry."
          : "CODEX_IMAGE_IMPORT_FAILED: missing, invalid or inaccessible image; no automatic retry / 图片缺失、格式无效或文件无法读取，请勿盲目重试",
    };
  }
}
