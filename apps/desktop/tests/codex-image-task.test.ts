import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, writeFile, rm, access } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { AgentEvent, AgentRuntime, ToolContext } from "@anypal/contracts";
import { runConnectionTask } from "../src/main/connections/connection-task-runner";
vi.mock("electron", () => ({
  nativeImage: { createFromBuffer: () => ({ isEmpty: () => false }) },
}));
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMZkAAAAASUVORK5CYII=",
  "base64",
);
let context: ToolContext;
beforeEach(async () => {
  context = {
    workspacePath: await mkdtemp(join(tmpdir(), "pal-image-task-test-")),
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
      expect(request.workspacePath).toContain("pal-image-");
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
it("snapshots authorized project and attachment references and cleans them after returning the real image", async () => {
  await writeFile(join(context.workspacePath!, "reference.png"), png);
  let paths: readonly string[] = [];
  const attachment = vi.fn(async () => png);
  const create = vi.fn(async (references: readonly string[]) => {
    paths = references;
    for (const path of paths) expect(await readFile(path)).toEqual(png);
    return runtime([result]);
  });
  const actual = await runConnectionTask(
    {
      content: "Edit a dog",
      connectionId: "test",
      capability: "pal.connection.image-generation",
      references: [
        "reference.png",
        "attachment:00000000-0000-0000-0000-000000000000",
      ],
    },
    context,
    create,
    attachment,
  );
  expect(actual).toEqual({ output: result.output, images: result.images });
  expect(create).toHaveBeenCalledTimes(1);
  expect(attachment).toHaveBeenCalledExactlyOnceWith(
    "00000000-0000-0000-0000-000000000000",
    expect.objectContaining({
      sessionId: context.sessionId,
      workspacePath: context.workspacePath,
      signal: expect.any(AbortSignal),
    }),
  );
  for (const path of paths) await expect(access(path)).rejects.toThrow();
});
it("missing results and quota failures do not retry", async () => {
  const create = vi.fn(async () => runtime([]));
  await expect(
    runConnectionTask(
      {
        content: "dog",
        connectionId: "test",
        capability: "pal.connection.image-generation",
        model: "ignored",
      },
      context,
      create,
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
        capability: "pal.connection.image-generation",
        model: "ignored",
      },
      context,
      failed,
    ),
  ).rejects.toThrow("USAGE_LIMIT");
  expect(failed).toHaveBeenCalledTimes(1);
});
it("invalid or outside references and cancellation never dispatch a CLI task", async () => {
  const create = vi.fn(async () => runtime([result]));
  await expect(
    runConnectionTask(
      {
        content: "dog",
        connectionId: "test",
        capability: "pal.connection.image-generation",
        model: "ignored",
        references: ["../outside.png"],
      },
      context,
      create,
    ),
  ).rejects.toThrow("PATH");
  await writeFile(join(context.workspacePath!, "fake.png"), "not a picture");
  await expect(
    runConnectionTask(
      {
        content: "dog",
        connectionId: "test",
        capability: "pal.connection.image-generation",
        model: "ignored",
        references: ["fake.png"],
      },
      context,
      create,
    ),
  ).rejects.toThrow("BYTES");
  await expect(
    runConnectionTask(
      {
        content: "dog",
        connectionId: "test",
        capability: "pal.connection.image-generation",
        model: "ignored",
      },
      { ...context, signal: AbortSignal.abort() },
      create,
    ),
  ).rejects.toThrow();
  expect(create).not.toHaveBeenCalled();
});
