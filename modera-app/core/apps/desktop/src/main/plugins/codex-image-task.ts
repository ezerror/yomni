import { mkdtemp, open, writeFile, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { AgentRuntime, ChatMessage, ToolContext } from "@modera/contracts";
import {
  imageReferencePath,
  imageType,
  type ImageRequest,
} from "./image-generation";
import { readExactFile } from "../infrastructure/read-exact-file";

/** References are validated by the host and snapshotted before the CLI can read them. */
export async function codexImageTask(
  input: ImageRequest,
  context: ToolContext,
  runtime: (references: readonly string[]) => Promise<AgentRuntime>,
  attachment?: (id: string, context: ToolContext) => Promise<Buffer>,
) {
  if (!context.workspacePath) throw new Error("IMAGE_PROJECT_REQUIRED");
  if (
    typeof input.prompt !== "string" ||
    !input.prompt.trim() ||
    input.prompt.length > 32000
  )
    throw new Error("IMAGE_PROMPT_INVALID");
  if (
    input.references &&
    (!Array.isArray(input.references) || input.references.length > 8)
  )
    throw new Error("IMAGE_REFERENCE_LIMIT");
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
  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(600000)]);
  signal.throwIfAborted();
  const directory = await mkdtemp(join(tmpdir(), "modera-image-"));
  const paths: string[] = [];
  try {
    for (const ref of input.references ?? []) {
      signal.throwIfAborted();
      let bytes: Buffer;
      if (typeof ref === "string" && ref.startsWith("attachment:")) {
        if (!attachment || !/^attachment:[0-9a-f-]{36}$/.test(ref))
          throw new Error("IMAGE_ATTACHMENT_UNAVAILABLE");
        bytes = await attachment(ref.slice(11), context);
      } else {
        const handle = await open(
          await imageReferencePath(context.workspacePath, ref),
          "r",
        );
        try {
          const stat = await handle.stat();
          if (!stat.isFile() || stat.size > 25 * 1024 * 1024)
            throw new Error("IMAGE_REFERENCE_INVALID");
          bytes = await readExactFile(
            handle,
            stat.size,
            "IMAGE_REFERENCE_CHANGED",
          );
        } finally {
          await handle.close();
        }
      }
      const type = imageType(bytes);
      const { nativeImage } = await import("electron");
      if (nativeImage.createFromBuffer(bytes).isEmpty())
        throw new Error("IMAGE_REFERENCE_INVALID");
      const path = join(directory, `${paths.length}.${type.split("/")[1]}`);
      await writeFile(path, bytes, { flag: "wx" });
      paths.push(path);
    }
    const agent = await runtime(paths);
    const message: ChatMessage = {
      id: randomUUID(),
      role: "user",
      createdAt: new Date().toISOString(),
      content: `Generate exactly one image, or edit the supplied references.\nRequested size: ${input.size ?? "auto"}. Requested quality: ${input.quality ?? "auto"}. These are preferences; do not claim unsupported settings were enforced.\n\n${input.prompt}`,
    };
    let result:
      | { output: string; images: NonNullable<ChatMessage["images"]> }
      | undefined;
    for await (const event of agent.run({
      ...context,
      sessionId: context.sessionId as import("@modera/contracts").SessionId,
      runId: context.runId as import("@modera/contracts").RunId,
      signal,
      messages: [message],
      tools: [],
    })) {
      if (
        event.type !== "external-tool" ||
        event.name !== "imageGeneration" ||
        event.status === "running"
      )
        continue;
      if (event.status === "failed")
        throw new Error(event.output ?? "CODEX_IMAGE_FAILED");
      if (result)
        throw new Error("CODEX_IMAGE_MULTIPLE_RESULTS: no automatic retry");
      if (!event.output || !event.images?.length)
        throw new Error("CODEX_IMAGE_RESULT_MISSING");
      result = { output: event.output, images: event.images };
    }
    if (!result)
      throw new Error(
        "CODEX_IMAGE_RESULT_MISSING: no automatic retry / Codex 未返回图片",
      );
    return { ...JSON.parse(result.output), images: result.images };
  } catch (error) {
    if (signal.aborted && !context.signal.aborted)
      throw new Error(
        "CODEX_IMAGE_TIMEOUT: Codex CLI 超过 10 分钟未完成，请检查对应 Codex 任务与代理连接；请求可能仍已消耗额度，不会自动重试",
      );
    throw error;
  } finally {
    for (const path of paths) await unlink(path).catch(() => {});
    await rmdir(directory).catch(() => {});
  }
}
