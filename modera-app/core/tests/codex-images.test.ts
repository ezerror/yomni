import { configureImageArtifacts } from "../apps/desktop/src/main/infrastructure/image-artifacts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  mkdtemp,
  readFile,
  rm,
  writeFile,
  mkdir,
  symlink,
  realpath,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type {
  AgentEvent,
  ChatMessage,
  ModelRequest,
  RunEvent,
} from "@modera/contracts";
import {
  completeCodexImage,
  codexGeneratedReferences,
} from "../apps/desktop/src/main/connections/protocols/codex-images";
import { codexTool } from "../apps/desktop/src/main/connections/protocols/tool-events";
import { CodexRuntime } from "../apps/desktop/src/main/connections/protocols/codex-runtime";
import { CliToolProjection } from "../apps/desktop/src/main/connections/tool-projection";
import type {
  AgentRpc,
  RpcMessage,
} from "../apps/desktop/src/main/connections/transport/stdio-rpc";

vi.mock("electron", () => ({
  nativeImage: { createFromBuffer: () => ({ isEmpty: () => false }) },
}));
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMZkAAAAASUVORK5CYII=",
  "base64",
);
let workspace: string;
let profile: string;
let request: ModelRequest;
const tool: Extract<AgentEvent, { type: "external-tool" }> = {
  type: "external-tool",
  id: "image-1",
  name: "imageGeneration",
  status: "completed",
};
beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), "modera-image-profile-"));
  configureImageArtifacts(profile);
  workspace = await mkdtemp(join(tmpdir(), "modera-codex-images-"));
  request = {
    workspacePath: workspace,
    sessionId: "session",
    runId: "run",
    signal: new AbortController().signal,
    messages: [
      { id: "u1", role: "user", content: "Draw a kite", createdAt: "" },
    ],
    tools: [],
  } as unknown as ModelRequest;
});
afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
  await rm(profile, { recursive: true, force: true });
});

it("imports actual CLI image fields as unique durable artifacts and persists pictures outside text history", async () => {
  const item = {
    result: png.toString("base64"),
    revisedPrompt: "A kite",
    status: "completed",
    failure: null,
  };
  const first = await completeCodexImage(tool, item, request, "codex-model");
  const second = await completeCodexImage(
    { ...tool, id: "image-2" },
    item,
    request,
    "codex-model",
  );
  const metadata = JSON.parse(first.output!);
  expect(first.status).toBe("completed");
  expect(first.images?.[0]?.data).toBe(item.result);
  expect(metadata.path).not.toBe(JSON.parse(second.output!).path);
  expect(await readFile(metadata.path)).toEqual(png);
  expect(first.output).not.toContain(item.result);
  expect(
    JSON.parse(
      await readFile(
        metadata.path.replace("image.png", "metadata.json"),
        "utf8",
      ),
    ),
  ).toMatchObject({
    provider: "codex-cli",
    model: "codex-model",
    cliItemId: "image-1",
  });
  const persisted: ChatMessage[] = [];
  const published: RunEvent[] = [];
  const projection = new CliToolProjection(
    "session" as never,
    "run" as never,
    async (messages) => {
      persisted.push(...messages);
    },
    async (event) => {
      published.push(event);
    },
  );
  await projection.accept({ ...tool, status: "running" });
  await projection.accept(first);
  await projection.accept(first);
  expect(persisted).toHaveLength(2);
  expect(persisted[0]?.toolCalls?.[0]?.name).toBe("cli.imageGeneration");
  expect(persisted[1]?.images).toEqual(first.images);
  expect(
    published.find((event) => event.type === "tool.finished"),
  ).toMatchObject({ message: { images: first.images } });
});
it("never serializes CLI base64 into ordinary tool text, including failed results", () => {
  const event = codexTool("item/completed", {
    item: {
      ...tool,
      type: "imageGeneration",
      result: png.toString("base64"),
      failure: { type: "usageLimitExceeded" },
    },
  });
  expect(event?.status).toBe("failed");
  expect(event?.output).not.toContain(png.toString("base64"));
});
it("supports the CLI savedPath field only inside the authorized project", async () => {
  await writeFile(join(workspace, "source.png"), png);
  expect(
    (
      await completeCodexImage(
        tool,
        { savedPath: join(workspace, "source.png") },
        request,
        "model",
      )
    ).status,
  ).toBe("completed");
  const outside = await completeCodexImage(
    tool,
    { savedPath: join(workspace, "..", "outside.png") },
    request,
    "model",
  );
  expect(outside.status).toBe("failed");
  expect(outside.images).toBeUndefined();
  await mkdir(join(workspace, "directory"));
  await symlink(
    join(workspace, "directory"),
    join(workspace, "linked"),
    "junction",
  );
  await writeFile(join(workspace, "directory", "image.png"), png);
  expect(
    (
      await completeCodexImage(
        tool,
        { savedPath: "linked/image.png" },
        request,
        "model",
      )
    ).status,
  ).toBe("failed");
});
it.each([
  {},
  { result: "not-an-image" },
  { result: "ZmFrZQ==" },
  { result: "https://example.com/picture.png" },
])("clearly fails missing or invalid CLI result %j", async (item) => {
  const result = await completeCodexImage(tool, item, request, "model");
  expect(result.status).toBe("failed");
  expect(result.images).toBeUndefined();
  expect(result.output).toContain("CODEX_IMAGE_IMPORT_FAILED");
});
it("rejects decoding failures and reports quota errors without placeholder pictures", async () => {
  const invalid = await completeCodexImage(
    tool,
    { result: png.toString("base64") },
    request,
    "model",
    async () => false,
  );
  expect(invalid.status).toBe("failed");
  const quota = await completeCodexImage(
    tool,
    { failure: { type: "usageLimitExceeded" } },
    request,
    "model",
  );
  expect(quota.output).toContain("USAGE_LIMIT");
  expect(quota.images).toBeUndefined();
});
it("stops importing on cancellation", async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(
    completeCodexImage(
      tool,
      { result: png.toString("base64") },
      { ...request, signal: controller.signal },
      "model",
    ),
  ).rejects.toThrow();
});
it("forwards only this conversation's images explicitly referenced by new user input", async () => {
  const event = await completeCodexImage(
    tool,
    { result: png.toString("base64") },
    request,
    "model",
  );
  const path = JSON.parse(event.output!).path;
  const history: ChatMessage = {
    id: "image-result",
    role: "tool",
    content: event.output!,
    images: event.images!,
    outcome: "completed",
    createdAt: "",
  };
  const edit = {
    ...request.messages[0]!,
    id: "edit",
    content: `Edit this image: ${path}`,
  };
  const next = { ...request, messages: [...request.messages, history, edit] };
  const binding = { threadId: "thread", lastMessageId: "u1" };
  expect(await codexGeneratedReferences(next, binding)).toEqual([
    { path: await realpath(path) },
  ]);
  expect(await codexGeneratedReferences({ ...next, messages: [edit] })).toEqual(
    [],
  );
  expect(
    await codexGeneratedReferences(next, { ...binding, lastMessageId: "edit" }),
  ).toEqual([]);
  await rm(path);
  await expect(codexGeneratedReferences(next, binding)).rejects.toThrow();
});
it("handles CLI image notifications end to end and imports duplicate completions only once", async () => {
  const listeners = new Set<(message: RpcMessage) => void>();
  const calls: { method: string; params: unknown }[] = [];
  const emit = (message: RpcMessage) => {
    for (const listener of listeners) listener(message);
  };
  const rpc = {
    async request(method: string, params: unknown) {
      calls.push({ method, params });
      if (method === "thread/start") return { thread: { id: "thread" } };
      if (method === "turn/start") {
        const item = {
          id: "image-1",
          type: "imageGeneration",
          status: "completed",
          result: png.toString("base64"),
          failure: null,
        };
        emit({
          method: "item/started",
          params: {
            threadId: "thread",
            turnId: "turn",
            item: { ...item, status: "inProgress", result: "" },
          },
        });
        emit({
          method: "item/completed",
          params: { threadId: "thread", turnId: "other-turn", item },
        });
        emit({
          method: "item/completed",
          params: { threadId: "thread", turnId: "turn", item },
        });
        emit({
          method: "item/completed",
          params: { threadId: "thread", turnId: "turn", item },
        });
        emit({
          method: "turn/completed",
          params: {
            threadId: "thread",
            turn: { id: "turn", status: "completed" },
          },
        });
        return { turn: { id: "turn" } };
      }
      return {};
    },
    subscribe(listener: (message: RpcMessage) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close() {},
    notify() {},
    reply() {},
    reject() {},
  } as AgentRpc;
  const runtime = new CodexRuntime(
    {
      connect: async () => rpc,
      load: async () => undefined,
      save: async () => {},
      approve: async () => false,
    },
    {
      profileId: "connection",
      model: "codex-model",
      reasoningEffort: "medium",
    },
  );
  const events: AgentEvent[] = [];
  for await (const event of runtime.run(request)) events.push(event);
  const completed = events.filter(
    (event) => event.type === "external-tool" && event.status === "completed",
  );
  expect(completed).toHaveLength(1);
  expect(completed[0]).toMatchObject({ images: [{ mimeType: "image/png" }] });
  expect(calls.filter((call) => call.method === "turn/start")).toHaveLength(1);
});
