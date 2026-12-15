import { expect, it } from "vitest";
import type { ModelRequest, ChatMessage, RunEvent } from "../src/domain";
import { CliToolProjection } from "../src/tool-projection";

it("publishes patch updates under one tool ID and saves the final changes", async () => {
  const messages: ChatMessage[] = [];
  const events: RunEvent[] = [];
  const projection = new CliToolProjection(
    "session" as never, "run" as never,
    async (items) => { messages.push(...items); },
    async (event) => { events.push(event); },
  );
  const event = {
    type: "external-tool" as const,
    id: "patch",
    name: "fileChange",
    executionOrigin: "codex-native" as const,
    status: "running" as const,
    order: 4,
  };
  const input = { changes: [{ path: "todo.html", kind: { type: "add" }, diff: "draft\n" }] };
  await projection.accept({ ...event, input: { changes: [] } });
  await projection.accept({ ...event, input });
  expect(events.at(-1)).toMatchObject({
    type: "tool.started", call: { id: "run:patch", input, activityOrder: 4 },
  });
  const final = { changes: [{ ...input.changes[0], diff: "final\n" }] };
  await projection.accept({ ...event, status: "completed", input: final });
  expect(messages).toHaveLength(2);
  expect(messages[0]?.toolCalls?.[0]).toMatchObject({ id: "run:patch", input: final });
});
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

it("saves a command outcome alongside unchanged streamed output", async () => {
  const messages: ChatMessage[] = [];
  const events: RunEvent[] = [];
  const projection = new CliToolProjection(
    "session" as never,
    "run" as never,
    async (items) => { messages.push(...items); },
    async (event) => { events.push(event); },
  );
  const command = {
    type: "external-tool" as const,
    name: "commandExecution",
    id: "shell",
    input: { command: "exit 7" },
  };
  await projection.accept({ ...command, status: "running" });
  await projection.accept({ type: "external-tool-output", id: "shell", delta: "error\r\n" });
  const commandOutcome = { exitCode: 7, durationMs: 850 };
  await projection.accept({ ...command, status: "failed", commandOutcome });
  expect(messages[1]).toMatchObject({ role: "tool", outcome: "failed", content: "error\r\n", commandOutcome });
  expect(events.find((event) => event.type === "tool.finished")).toMatchObject({
    message: messages[1],
  });
});

it("keeps large native command output in the transcript and bounds live and journal events", async () => {
  const messages: ChatMessage[] = [];
  const events: RunEvent[] = [];
  const projection = new CliToolProjection(
    "session" as ModelRequest["sessionId"],
    "run" as ModelRequest["runId"],
    async (items) => { messages.push(...items); },
    async (event) => { events.push(event); },
  );
  const command = { type: "external-tool" as const, id: "tool", name: "commandExecution", executionOrigin: "codex-native" as const };
  const chunk = "output\n".repeat(9000);
  await projection.accept({ ...command, status: "running" });
  for (let i = 0; i < 10; i++)
    await projection.accept({ type: "external-tool-output", id: command.id, delta: chunk });
  await projection.accept({ ...command, status: "completed", output: "" });
  const saved = messages[1]!;
  expect(saved.content).toBe(chunk.repeat(10));
  expect(saved.toolOutputLength).toBeUndefined();
  const live = events.flatMap((event) => event.type === "tool.output.delta" ? [event.delta] : []).join("");
  expect(live).toBe(saved.content.slice(0, 64 * 1024));
  const finished = events.find((event) => event.type === "tool.finished");
  const step = events.find((event) => event.type === "run.step.saved");
  expect(finished?.message).toMatchObject({ content: saved.content.slice(0, 4096), toolOutputLength: saved.content.length });
  expect(step?.messages[1]).toEqual(finished?.message);
});

const codexStream = "A中-missing-中Z";
const codexTruncation = "A\uFFFD\n... 13 bytes omitted ...\n\uFFFDZ";

it.each([
  { label: "matching UTF-8 ranges", streamed: codexStream, output: codexTruncation, restored: true },
  { label: "incomplete stream", streamed: "A中-missing-中", output: codexTruncation },
  { label: "different tail", streamed: "A中-missing-中Y", output: codexTruncation },
  { label: "different byte count", streamed: codexStream, output: codexTruncation.replace("13", "12") },
  { label: "additional diagnostic", streamed: codexStream, output: codexTruncation + "\nProcess timed out" },
  { label: "other provider", streamed: codexStream, output: codexTruncation, otherProvider: true },
])("saves the right completed command output for $label", async ({
  streamed, output, restored, otherProvider,
}) => {
  const messages: ChatMessage[] = [];
  const events: RunEvent[] = [];
  const projection = new CliToolProjection(
    "session" as ModelRequest["sessionId"],
    "run" as ModelRequest["runId"],
    async (items) => { messages.push(...items); },
    async (event) => { events.push(event); },
  );
  const command = {
    type: "external-tool" as const,
    name: "commandExecution",
    id: "shell",
    ...(otherProvider ? {} : { executionOrigin: "codex-native" as const }),
  };
  await projection.accept({ ...command, status: "running" });
  await projection.accept({ type: "external-tool-output", id: "shell", delta: streamed.slice(0, 4) });
  await projection.accept({ type: "external-tool-output", id: "shell", delta: streamed.slice(4) });
  const commandOutcome = { exitCode: 0, durationMs: 1000 };
  await projection.accept({ ...command, status: "completed", output, commandOutcome });
  expect(messages[1]).toMatchObject({
    content: restored ? streamed : output,
    outcome: "completed",
    commandOutcome,
  });
  expect(events.find((event) => event.type === "tool.finished")).toMatchObject({
    message: messages[1],
  });
});

it.each(["cancelled", "failed"] as const)(
  "keeps partial stdout when a CLI command is %s without an item result",
  async (status) => {
    const messages: ChatMessage[] = [];
    const events: RunEvent[] = [];
    const projection = new CliToolProjection(
      "session" as ModelRequest["sessionId"],
      "run" as ModelRequest["runId"],
      async (items) => { messages.push(...items); },
      async (event) => { events.push(event); },
    );
    const command = {
      type: "external-tool" as const,
      name: "commandExecution",
      status: "running" as const,
      executionOrigin: "codex-native" as const,
      input: { command: "Write-Output 'first'; Start-Sleep 20" },
    };
    await projection.accept({ ...command, id: "with-output" });
    await projection.accept({ ...command, id: "without-output" });
    await projection.accept({ type: "external-tool-output", id: "with-output", delta: "first\r\n" });
    await projection.accept({ type: "external-tool-output", id: "with-output", delta: "second\r\n" });
    await projection.finish(status);
    await projection.finish(status);

    expect(messages).toHaveLength(4);
    expect(messages[0]?.toolCalls?.[0]).toMatchObject({
      id: "run:with-output",
      executionOrigin: "codex-native",
      input: command.input,
    });
    expect(messages[1]).toMatchObject({
      role: "tool", outcome: status, content: "first\r\nsecond\r\n",
    });
    expect(messages[1]?.commandOutcome).toBeUndefined();
    expect(messages[3]?.content).toEqual(status === "cancelled"
      ? ""
      : expect.stringContaining("before reporting the outcome"));
    expect(events.filter((event) => event.type === "tool.finished")).toHaveLength(2);
  },
);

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

it("enriches an initial web search with completed targets and preserves its query", async () => {
  const messages: ChatMessage[] = [];
  const projection = new CliToolProjection(
    "session" as never, "run" as never,
    async items => { messages.push(...items); }, async () => {},
  );
  const event = {
    type: "external-tool", id: "web", name: "webSearch", executionOrigin: "codex-native",
  } as const;
  await projection.accept({ ...event, status: "running", input: { query: "news" } });
  await projection.accept({ ...event, status: "completed", input: { type: "search", queries: ["weather"] } });
  expect(messages[0]?.toolCalls?.[0]?.input).toEqual({ query: "news", type: "search", queries: ["weather"] });
});
