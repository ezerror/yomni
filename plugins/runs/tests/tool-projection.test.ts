import { expect, it } from "vitest";
import type { ModelRequest, ChatMessage, RunEvent } from "../src/domain";
import { CliToolProjection } from "../src/tool-projection";
it("persists CLI tool evidence without asking Yomni to execute it or clearing the draft", async () => {
  const messages: ChatMessage[] = [];
  const events: RunEvent[] = [];
  const projection = new CliToolProjection(
    "session" as ModelRequest["sessionId"],
    "run" as ModelRequest["runId"],
    async (items) => {
      messages.push(...items);
    },
    async (event) => {
      events.push(event);
    },
  );
  await projection.accept({
    type: "external-tool",
    id: "1",
    name: "Bash",
    status: "running",
    executionOrigin: "codex-native",
  });
  await projection.accept({
    type: "external-tool",
    id: "1",
    name: "Bash",
    input: { command: "echo fixture" },
    status: "running",
  });
  await projection.accept({
    type: "external-tool-output",
    id: "1",
    delta: "fixture\r\n",
  });
  expect(events.at(-1)).toMatchObject({
    type: "tool.output.delta",
    toolCallId: "run:1",
    delta: "fixture\r\n",
  });
  await projection.accept({
    type: "external-tool",
    id: "1",
    name: "Bash",
    status: "completed",
    output: "fixture",
  });
  await projection.accept({
    type: "external-tool",
    id: "1",
    name: "Bash",
    status: "completed",
    output: "duplicate",
  });
  expect(messages).toHaveLength(2);
  expect(messages[1]?.content).toBe("fixture");
  expect(messages[0]?.toolCalls?.[0]?.input).toEqual({
    command: "echo fixture",
  });
  expect(messages[0]?.toolCalls?.[0]?.executionOrigin).toBe("codex-native");
  expect(events[0]).toMatchObject({
    type: "tool.started",
    call: { executionOrigin: "codex-native" },
  });
  expect(events.at(-1)).toMatchObject({
    type: "run.step.saved",
    preserveDraft: true,
  });
});

it("persists image evidence once and never puts its base64 in ordinary text", async () => {
  const messages: ChatMessage[] = [];
  const events: RunEvent[] = [];
  const images = [{ mimeType: "image/png" as const, data: "cGljdHVyZQ==" }];
  const projection = new CliToolProjection(
    "session" as never,
    "run" as never,
    async (items) => {
      messages.push(...items);
    },
    async (event) => {
      events.push(event);
    },
  );
  const image = {
    type: "external-tool" as const,
    id: "image",
    name: "imageGeneration",
    status: "completed" as const,
    output: JSON.stringify({ provider: "codex-cli" }),
    images,
  };
  await projection.accept({ ...image, status: "running" });
  await projection.accept(image);
  await projection.accept(image);
  expect(messages).toHaveLength(2);
  expect(messages[1]?.images).toEqual(images);
  expect(messages[1]?.content).not.toContain(images[0]!.data);
  expect(events.filter((event) => event.type === "tool.finished")).toHaveLength(
    1,
  );
});
