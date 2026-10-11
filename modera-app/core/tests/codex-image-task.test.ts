import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, writeFile, rm, access } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { AgentEvent, AgentRuntime, ToolContext } from "@modera/contracts";
import { codexImageTask } from "../apps/desktop/src/main/plugins/codex-image-task";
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
    workspacePath: await mkdtemp(join(tmpdir(), "modera-image-task-test-")),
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
    kind: "generated-image",
    path: "generated-images/test/image.png",
    provider: "codex-cli",
  }),
  images: [{ mimeType: "image/png", data: png.toString("base64") }],
};
function runtime(events: AgentEvent[]): AgentRuntime {
  return {
    async *run(request) {
      expect(request.messages).toHaveLength(1);
      expect(request.messages[0]?.content).toContain(
        "Generate exactly one image",
      );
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
  const actual = await codexImageTask(
    {
      prompt: "Edit a dog",
      model: "irrelevant-api-model",
      references: [
        "reference.png",
        "attachment:00000000-0000-0000-0000-000000000000",
      ],
    },
    context,
    create,
    attachment,
  );
  expect(actual).toMatchObject({
    kind: "generated-image",
    provider: "codex-cli",
    images: result.images,
  });
  expect(create).toHaveBeenCalledTimes(1);
  expect(attachment).toHaveBeenCalledExactlyOnceWith(
    "00000000-0000-0000-0000-000000000000",
    context,
  );
  for (const path of paths) await expect(access(path)).rejects.toThrow();
});
it("missing results and quota failures do not retry", async () => {
  const create = vi.fn(async () => runtime([]));
  await expect(
    codexImageTask({ prompt: "dog", model: "ignored" }, context, create),
  ).rejects.toThrow("RESULT_MISSING");
  expect(create).toHaveBeenCalledTimes(1);
  const failed = vi.fn(async () =>
    runtime([
      { ...result, status: "failed", output: "CODEX_IMAGE_USAGE_LIMIT" },
    ]),
  );
  await expect(
    codexImageTask({ prompt: "dog", model: "ignored" }, context, failed),
  ).rejects.toThrow("USAGE_LIMIT");
  expect(failed).toHaveBeenCalledTimes(1);
});
it("invalid or outside references and cancellation never dispatch a CLI task", async () => {
  const create = vi.fn(async () => runtime([result]));
  await expect(
    codexImageTask(
      { prompt: "dog", model: "ignored", references: ["../outside.png"] },
      context,
      create,
    ),
  ).rejects.toThrow("PATH");
  await writeFile(join(context.workspacePath!, "fake.png"), "not a picture");
  await expect(
    codexImageTask(
      { prompt: "dog", model: "ignored", references: ["fake.png"] },
      context,
      create,
    ),
  ).rejects.toThrow("BYTES");
  await expect(
    codexImageTask(
      { prompt: "dog", model: "ignored" },
      { ...context, signal: AbortSignal.abort() },
      create,
    ),
  ).rejects.toThrow();
  expect(create).not.toHaveBeenCalled();
});
