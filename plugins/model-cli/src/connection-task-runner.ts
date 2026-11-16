import { mkdtemp, writeFile, rm, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { AgentRuntime, ChatMessage, ToolContext } from "@yomni/contracts";
import type { ModelConnectionTaskInput } from "@yomni/contracts/model-cli";
import { imageType } from "./protocols/image-bytes";

/** References arrive through the declared service as bytes and are snapshotted before the CLI can read them. */
export async function runConnectionTask(
  input: ModelConnectionTaskInput,
  context: ToolContext,
  runtime: (references: readonly string[]) => Promise<AgentRuntime>,
  inspect: (bytes: Buffer) => Promise<boolean>,
) {
  if (input.capability !== "yomni.connection.image-generation")
    throw new Error("Connection capability unavailable");
  if (!context.workspacePath) throw new Error("IMAGE_PROJECT_REQUIRED");
  if (
    typeof input.content !== "string" ||
    !input.content.trim() ||
    input.content.length > 32000
  )
    throw new Error("IMAGE_PROMPT_INVALID");
  if (
    input.references &&
    (!Array.isArray(input.references) || input.references.length > 8)
  )
    throw new Error("IMAGE_REFERENCE_LIMIT");
  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(600000)]);
  signal.throwIfAborted();
  const directory = await mkdtemp(join(tmpdir(), "yomni-image-"));
  const paths: string[] = [];
  try {
    for (const ref of input.references ?? []) {
      signal.throwIfAborted();
      if (
        !(ref.bytes instanceof Uint8Array) ||
        !ref.bytes.byteLength ||
        ref.bytes.byteLength > 25 * 1024 * 1024
      )
        throw new Error("IMAGE_REFERENCE_INVALID");
      const bytes = Buffer.from(ref.bytes);
      const type = imageType(bytes);
      if (!(await inspect(bytes))) throw new Error("IMAGE_REFERENCE_INVALID");
      const path = join(directory, `${paths.length}.${type.split("/")[1]}`);
      await writeFile(path, bytes, { flag: "wx" });
      paths.push(path);
    }
    const agent = await runtime(paths);
    const message: ChatMessage = {
      id: randomUUID(),
      role: "user",
      createdAt: new Date().toISOString(),
      content: input.content,
    };
    let result:
      | { output: string; images: NonNullable<ChatMessage["images"]> }
      | undefined;
    for await (const event of agent.run({
      ...context,
      workspacePath: directory,
      sessionId: context.sessionId as import("@yomni/contracts").SessionId,
      runId: context.runId as import("@yomni/contracts").RunId,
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
    return result;
  } catch (error) {
    if (signal.aborted && !context.signal.aborted)
      throw new Error(
        "CODEX_IMAGE_TIMEOUT: Codex CLI 超过 10 分钟未完成，请检查对应 Codex 任务与代理连接；请求可能仍已消耗额度，不会自动重试",
      );
    throw error;
  } finally {
    // Only the exact mkdtemp child may be recursively removed. Never clean a provider path.
    const target = resolve(directory);
    if (
      dirname(target) !== resolve(tmpdir()) ||
      !target.startsWith(join(resolve(tmpdir()), "yomni-image-"))
    )
      throw new Error("Invalid connection task cleanup path");
    const info = await lstat(target);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error("Unsafe connection task cleanup path");
    await rm(target, { recursive: true, force: true });
  }
}
