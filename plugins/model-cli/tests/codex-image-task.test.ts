import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, writeFile, rm, access } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { AgentEvent, AgentRuntime, ToolContext } from "@yomni/contracts";
import { runConnectionTask } from "../src/connection-task-runner";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMZkAAAAASUVORK5CYII=",
  "base64",
);
let context: ToolContext;
beforeEach(async () => {
  context = {
    workspacePath: await mkdtemp(join(tmpdir(), "yomni-image-task-test-")),
    sessionId: "s",
    runId: "r",
    signal: new AbortController().signal,
  };
});
afterEach(async () => {
  await rm(context.workspacePath!, { recursive: true, force: true });
});
const result: AgentEvent = {
  type: "external-tool",
  id: "i",
  name: "imageGeneration",
  status: "completed",
  output: JSON.stringify({
    provider: "codex-cli",
  }),
  images: [{ mimeType: "image/png", data: png.toString("base64") }],
};
function runtime(events: AgentEvent[]): AgentRuntime {
  return {
    async *run(request) {
      expect(request.workspacePath).not.toBe(context.workspacePath);
      expect(request.workspacePath).toContain("yomni-image-");
      await writeFile(
        join(request.workspacePath!, "native-result.tmp"),
        "temporary provider output",
      );
      expect(request.messages).toHaveLength(1);
      expect(request.messages[0]?.content).toContain("dog");
      for (const event of events) yield event;
    },
  };
}
it("snapshots caller-authorized byte references and cleans them after returning the real image", async () => {
  await writeFile(join(context.workspacePath!, "reference.png"), png);
  let paths: readonly string[] = [];
  const inspect = vi.fn(async () => true);
  const create = vi.fn(async (references: readonly string[]) => {
    paths = references;
    for (const path of paths) expect(await readFile(path)).toEqual(png);
    return runtime([result]);
  });
  const actual = await runConnectionTask(
    {
      content: "Edit a dog",
      connectionId: "test",
      capability: "yomni.connection.image-generation",
      references: [{ bytes: png }, { bytes: png }],
    },
    context,
    create,
    inspect,
  );
  expect(actual).toEqual({ output: result.output, images: result.images });
  expect(create).toHaveBeenCalledTimes(1);
  expect(inspect).toHaveBeenCalledTimes(2);
  for (const path of paths) await expect(access(path)).rejects.toThrow();
});
it("missing results and quota failures do not retry", async () => {
  const create = vi.fn(async () => runtime([]));
  await expect(
    runConnectionTask(
      {
        content: "dog",
        connectionId: "test",
        capability: "yomni.connection.image-generation",
        model: "ignored",
      },
      context,
      create,
      async () => true,
    ),
  ).rejects.toThrow("RESULT_MISSING");
  expect(create).toHaveBeenCalledTimes(1);
  const failed = vi.fn(async () =>
    runtime([
      { ...result, status: "failed", output: "CODEX_IMAGE_USAGE_LIMIT" },
    ]),
  );
  await expect(
    runConnectionTask(
      {
        content: "dog",
        connectionId: "test",
        capability: "yomni.connection.image-generation",
        model: "ignored",
      },
      context,
      failed,
      async () => true,
    ),
  ).rejects.toThrow("USAGE_LIMIT");
  expect(failed).toHaveBeenCalledTimes(1);
});
it("invalid byte references and cancellation never dispatch a CLI task", async () => {
  const create = vi.fn(async () => runtime([result]));
  await expect(
    runConnectionTask(
      {
        content: "dog",
        connectionId: "test",
        capability: "yomni.connection.image-generation",
        model: "ignored",
        references: [{ bytes: new Uint8Array() }],
      },
      context,
      create,
      async () => true,
    ),
  ).rejects.toThrow("INVALID");
  await writeFile(join(context.workspacePath!, "fake.png"), "not a picture");
  await expect(
    runConnectionTask(
      {
        content: "dog",
        connectionId: "test",
        capability: "yomni.connection.image-generation",
        model: "ignored",
        references: [{ bytes: new Uint8Array(Buffer.from("not a picture")) }],
      },
      context,
      create,
      async () => true,
    ),
  ).rejects.toThrow("BYTES");
  await expect(
    runConnectionTask(
      {
        content: "dog",
        connectionId: "test",
        capability: "yomni.connection.image-generation",
        model: "ignored",
      },
      { ...context, signal: AbortSignal.abort() },
      create,
      async () => true,
    ),
  ).rejects.toThrow();
  expect(create).not.toHaveBeenCalled();
});
