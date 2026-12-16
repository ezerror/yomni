import { modelOwnerFixture } from "../../../tools/test-fixtures/model-owner";
import { describe, expect, it, vi } from "vitest";
import { RUN_SAVE_MESSAGES } from "@yomni/contracts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import type {
  ChatMessage,
  Conversation,
  RunEvent,
  RunId,
  SessionEvent,
  SessionId,
} from "@yomni/contracts";
import {
  MODEL_NO_VISIBLE_RESPONSE,
  ModelStreamInterruptedError,
  type ModelAdapter,
} from "@yomni/contracts";
import { ToolExecutor, ToolRegistry } from "@yomni/tool-runtime";
import {
  SessionEventJournal,
  type SessionEventStore,
} from "@yomni/agent-host";
import { createRunComponent } from "./fixtures/run-component";
import type { AttachmentClient } from "@yomni/plugin-sdk/attachments";
import { conversationOwner } from "../../../tools/test-fixtures/conversation-owner";
import { openAiMessages } from "../../../tools/test-fixtures/model-wire";
import { installRemoteWorkspaceTransport } from "../../../packages/plugin-sdk/src/workspace-transport";
import { readFile as readWorkspaceFile } from "../../../packages/plugin-sdk/src/workspace-fs";

const sessionId = "00000000-0000-0000-0000-000000000001" as SessionId;

async function harness(
  adapter: ModelAdapter,
  workspacePath?: (projectId: string) => string | Promise<string>,
  failures?: { finishRun?: boolean },
  _attachments?: AttachmentClient,
  executor?: ToolExecutor,
) {
  const owner = await conversationOwner({
    content: true,
    faults: {
      runPrepare: async (_input, perform) => {
        if (failures?.finishRun) throw new Error("disk unavailable");
        return perform();
      },
    },
  });
  const events: RunEvent[] = [];
  const conversations = owner.conversations;
  const messages = async () =>
    (await conversations.get(sessionId))?.messages ?? [];
  const models = {
    async supportsImages() {
      return true;
    },
    async resolve() {
      return {
        id: "profile",
        enabled: true,
        name: "测试",
        protocol: "openai-chat" as const,
        baseUrl: "https://example.test/v1",
        defaultModel: "model",
        models: ["model"],
        hasApiKey: true,
        updatedAt: "",
        apiKey: "secret",
      };
    },
  };
  const service = createRunComponent(
    conversations as never,
    models as never,
    new SessionEventJournal(owner.runs.journal),
    (event) => events.push(event),
    () => adapter,
    executor,
    workspacePath,
    owner.attachments,
  );
  return { service, events, messages, models, attachments: owner.attachments };
}

const input = {
  projectId: "default",
  sessionId,
  content: "你好",
  selection: {
    profileId: "profile",
    model: "model",
    reasoningEffort: "high" as const,
  },
};

describe("RunService", () => {
  it.each(["completed", "cancelled"] as const)(
    "releases the workspace only after a %s execution settles",
    async (outcome) => {
      let running: (() => void) | undefined;
      const started = new Promise<void>((resolve) => {
        running = resolve;
      });
      let finish: (() => void) | undefined;
      const pending = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const { service, events } = await harness(
        {
          async *stream(request) {
            running!();
            if (outcome === "cancelled") {
              await new Promise<void>((resolve) => {
                request.signal.addEventListener("abort", () => resolve(), {
                  once: true,
                });
                if (request.signal.aborted) resolve();
              });
              request.signal.throwIfAborted();
            } else {
              await pending;
              yield { type: "text-delta", text: "Done" };
              yield { type: "completed" };
            }
          },
        },
        () => "D:/workspace",
      );
      const controller = new AbortController();
      const release = vi.fn();
      service.setWorkspaceLease(async () => ({
        resource: "workspace",
        path: "D:/workspace",
        owner: "workflow",
        generation: Symbol(),
        signal: controller.signal,
        assertActive: () => controller.signal.throwIfAborted(),
        release,
      }));
      await service.start(input);
      await started;
      expect(release).not.toHaveBeenCalled();
      if (outcome === "cancelled")
        controller.abort(new Error("Resource provider stopped"));
      else finish!();
      await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
      expect(events.some((event) => event.type === `run.${outcome}`)).toBe(
        true,
      );
    },
  );

  it("returns a remote tool failure to the actual Agent loop and completes its reply", async () => {
    const remote = "ssh://offline/opt/component";
    const file = vi.fn(async () => {
      throw new Error("SSH_DISCONNECTED");
    });
    const uninstall = installRemoteWorkspaceTransport({
      connected: () => false,
      file,
      spawn: () => {
        throw new Error("Unexpected spawn");
      },
      pty: async () => {
        throw new Error("Unexpected pty");
      },
    });
    try {
      const registry = new ToolRegistry();
      registry.register("test.remote", {
        definition: {
          id: "remote_read",
          title: "Read",
          description: "Read remote file",
          inputSchema: { type: "object" },
          requiredPermissions: ["yomni.fs.read"],
          concurrency: "independent-read",
        },
        execute: async (_input, context) =>
          readWorkspaceFile(context.workspacePath! + "/file", "utf8"),
      });
      const executor = new ToolExecutor(
        registry,
        async () => true,
        new Set(["yomni.fs.read"]),
      );
      let round = 0;
      const { service, events, messages } = await harness(
        {
          async *stream(request) {
            if (round++ === 0)
              yield {
                type: "tool-call",
                id: "remote-call",
                name: "remote_read",
                input: {},
              };
            else {
              expect(request.messages.at(-1)).toMatchObject({
                role: "tool",
                content: expect.stringContaining("SSH_DISCONNECTED"),
              });
              yield { type: "text-delta", text: "SSH 不可用，可以继续聊天" };
            }
            yield { type: "completed" };
          },
        },
        () => remote,
        undefined,
        undefined,
        executor,
      );
      await service.start(input);
      await waitFor(() =>
        events.some((event) => event.type === "run.completed"),
      );
      expect(file).toHaveBeenCalledOnce();
      expect((await messages()).at(-1)).toMatchObject({
        role: "assistant",
        outcome: "completed",
        content: "SSH 不可用，可以继续聊天",
      });
      expect(events.some((event) => event.type === "run.failed")).toBe(false);
    } finally {
      uninstall();
    }
  });
  it("sends and completes repeated API replies in a saved SSH project without contacting the offline server", async () => {
    const root = await mkdtemp(join(tmpdir(), "yomni-offline-chat-"));
    const remote = "ssh://offline/opt/component";
    const file = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const uninstall = installRemoteWorkspaceTransport({
      connected: () => false,
      file,
      spawn: () => {
        throw new Error("ECONNREFUSED");
      },
      pty: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    try {
      // The run consumer receives a previously resolved workspace capability;
      // project-owner restart/offline behavior is tested in that plugin's suite.
      const projects = {
        ensureWorkspace: async (_id: string, _session: string) => remote,
      };
      const observed: (string | undefined)[] = [];
      const { service, events, messages } = await harness(
        {
          async *stream(request) {
            observed.push(request.workspacePath);
            yield { type: "text-delta", text: "仍可对话" };
            yield { type: "completed" };
          },
        },
        (id) => projects.ensureWorkspace(id, sessionId),
      );
      for (const content of ["你好", "继续聊"]) {
        if (content === "继续聊")
          await expect(
            readWorkspaceFile(remote + "/AGENTS.md", "utf8"),
          ).rejects.toThrow("ECONNREFUSED");
        const start = events.length;
        await service.start({ ...input, content });
        await waitFor(() =>
          events.slice(start).some((event) => event.type === "run.completed"),
        );
        expect(file).toHaveBeenCalledTimes(content === "你好" ? 0 : 1);
      }
      expect(observed).toEqual([remote, remote]);
      expect(
        (await messages()).filter((message) => message.role === "assistant"),
      ).toHaveLength(2);
      expect(events.some((event) => event.type === "run.failed")).toBe(false);
    } finally {
      uninstall();
      await rm(root, { recursive: true, force: true });
    }
  });
  it("includes uploaded image bytes in the actual OpenAI-compatible HTTP request", async () => {
    const root = await mkdtemp(join(tmpdir(), "yomni-vision-http-"));
    let closeModels: (() => Promise<void>) | undefined;
    let body: Record<string, unknown> | undefined;
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<
        string,
        unknown
      >;
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.end(
        'data: {"choices":[{"delta":{"content":"seen"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      );
    });
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Missing test server address");
      const modelOwner = await modelOwnerFixture(join(root, "models"));
      closeModels = modelOwner.close;
      const saved = await modelOwner.client.save({
        name: "Vision fixture",
        protocol: "openai-chat",
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
        apiKey: "test",
        models: ["deepseek-flash"],
        defaultModel: "deepseek-flash",
      });
      const adapter = modelOwner.client.createAdapter(saved, {
        selection: {
          profileId: saved.id,
          model: "deepseek-flash",
          reasoningEffort: "none",
        },
      } as never);
      const { service, events, attachments } = await harness(adapter);
      const file = await attachments.upload(
        "screen.png",
        Buffer.from([1, 2, 3]),
      );
      await service.start({ ...input, attachmentIds: [file.id] });
      await waitFor(() =>
        events.some((event) => event.type === "run.completed"),
      );
      const messages = body?.messages as { role: string; content: unknown }[];
      expect(body?.model).toBe("deepseek-flash");
      expect(
        messages.find((message) => message.role === "user")?.content,
      ).toEqual(
        expect.arrayContaining([
          {
            type: "image_url",
            image_url: { url: "data:image/png;base64,AQID" },
          },
        ]),
      );
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await closeModels?.();
      await rm(root, { recursive: true, force: true });
    }
  });
  it("sends an uploaded image through the built Agent runtime to the model request", async () => {
    const root = await mkdtemp(join(tmpdir(), "yomni-vision-run-"));
    try {
      let received: Awaited<ReturnType<typeof openAiMessages>> | undefined;
      const { service, events, attachments } = await harness({
        async *stream(request) {
          received = await openAiMessages(request.messages);
          yield { type: "text-delta", text: "image received" };
          yield { type: "completed" };
        },
      });
      const file = await attachments.upload(
        "screen.png",
        Buffer.from([1, 2, 3]),
      );
      await service.start({ ...input, attachmentIds: [file.id] });
      await waitFor(() =>
        events.some((event) => event.type === "run.completed"),
      );
      const user = received?.find((message) => message.role === "user");
      expect(user?.content).toEqual(
        expect.arrayContaining([
          {
            type: "image_url",
            image_url: { url: "data:image/png;base64,AQID" },
          },
        ]),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it("reserves a session before resolving a profile and releases a failed start", async () => {
    const { service, models, events } = await harness({
      async *stream() {
        yield { type: "text-delta", text: "Done" };
        yield { type: "completed" };
      },
    });
    const resolve = models.resolve.bind(models);
    let reject!: (error: Error) => void;
    let calls = 0;
    models.resolve = () => {
      calls++;
      return new Promise((_, fail) => {
        reject = fail;
      });
    };
    const first = service.start(input);
    const failed = expect(first).rejects.toThrow("profile unavailable");
    await expect(service.start(input)).rejects.toThrow("已有任务");
    await vi.waitFor(() => expect(calls).toBe(1));
    reject(new Error("profile unavailable"));
    await failed;
    models.resolve = resolve;
    await service.start(input);
    await waitFor(() => events.some((event) => event.type === "run.completed"));
  });

  it("captures the explicit project root before asynchronous model work", async () => {
    let root = "D:/projects/one";
    let observed: string | undefined;
    const adapter: ModelAdapter = {
      async *stream(request) {
        observed = request.workspacePath;
        yield { type: "text-delta", text: "ok" };
        yield { type: "completed" };
      },
    };
    const { service, events } = await harness(adapter, (id) => {
      expect(id).toBe("default");
      return root;
    });
    const pending = service.start(input);
    root = "D:/projects/two";
    await pending;
    await waitFor(() => events.some((event) => event.type === "run.completed"));
    expect(observed).toBe("D:/projects/one");
  });
  it("streams and persists a completed assistant response", async () => {
    const adapter: ModelAdapter = {
      async *stream() {
        yield { type: "thinking-delta", text: "分析" };
        yield { type: "text-delta", text: "你" };
        yield { type: "text-delta", text: "好" };
        yield {
          type: "completed",
          usage: {
            inputTokens: 100,
            outputTokens: 8,
            cacheReadTokens: 60,
            reasoningTokens: 5,
          },
        };
      },
    };
    const { service, events, messages } = await harness(adapter);
    await service.start(input);
    await waitFor(() => events.some((event) => event.type === "run.completed"));
    expect(
      (await messages()).map((message) => [message.role, message.content]),
    ).toEqual([
      ["user", "你好"],
      ["assistant", "你好"],
    ]);
    expect(
      events.filter((event) => event.type === "model.text.delta"),
    ).toHaveLength(2);
    expect((await messages())[1]).toMatchObject({
      thinking: "分析",
      metrics: {
        model: "model",
        usageSource: "provider",
        thinkingTokens: 5,
        thinkingTokensEstimated: false,
        usage: {
          inputTokens: 100,
          outputTokens: 8,
          cacheReadTokens: 60,
          reasoningTokens: 5,
        },
      },
    });
    expect(events.some((event) => event.type === "run.metrics")).toBe(true);
  });

  it("cancels an active model stream", async () => {
    const adapter: ModelAdapter = {
      async *stream(request) {
        if (request.signal.aborted)
          throw new DOMException("Aborted", "AbortError");
        await new Promise<void>((_resolve, reject) =>
          request.signal.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          ),
        );
      },
    };
    const { service, events, messages } = await harness(adapter);
    const { runId } = await service.start(input);
    expect(service.cancel(runId as RunId)).toBe(true);
    await waitFor(() => events.some((event) => event.type === "run.cancelled"));
    expect(await messages()).toMatchObject([
      { role: "user" },
      {
        role: "assistant",
        sourceRunId: runId,
        content: "",
        outcome: "cancelled",
        metrics: { durationMs: expect.any(Number) },
      },
    ]);
  });

  it("publishes a safe failure event without persisting a fake reply", async () => {
    const adapter: ModelAdapter = {
      async *stream() {
        throw new Error("provider unavailable");
      },
    };
    const { service, events, messages } = await harness(adapter);
    await service.start(input);
    await waitFor(() => events.some((event) => event.type === "run.failed"));
    expect(await messages()).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({
      type: "run.failed",
      message: "provider unavailable",
    });
  });

  it.each([
    { thinking: "analysis", text: "" },
    { thinking: "analysis", text: " \n\t" },
    { thinking: "", text: "" },
  ])("does not report an empty completed model response as success: %j", async ({ thinking, text }) => {
    let requests = 0;
    const usage = { inputTokens: 17, outputTokens: 8, reasoningTokens: 6 };
    const { service, events, messages } = await harness({
      async *stream() {
        requests++;
        if (thinking) yield { type: "thinking-delta", text: thinking };
        if (text) yield { type: "text-delta", text };
        yield { type: "completed", usage };
      },
    });
    await service.start(input);
    await waitFor(() => events.some((event) => event.type === "run.failed"));
    expect(requests).toBe(1);
    expect(events.some((event) => event.type === "run.completed")).toBe(false);
    expect(events.at(-1)).toMatchObject({
      type: "run.failed",
      message: MODEL_NO_VISIBLE_RESPONSE,
    });
    expect((await messages()).at(-1)).toMatchObject({
      role: "assistant",
      outcome: "failed",
      content: text,
      thinking,
      metrics: { usageSource: "provider", usage },
    });
  });

  it.each([true, false])("finishes a tool-only turn successfully only if its tool succeeded: %s", async (succeeds) => {
    const registry = new ToolRegistry();
    const execute = vi.fn(async () => {
      if (!succeeds) throw new Error("tool unavailable");
      return { result: "operation finished" };
    });
    registry.register("test.owner", {
      definition: {
        id: "finish_work",
        title: "Finish work",
        description: "Finish work for this turn",
        inputSchema: { type: "object" },
        requiredPermissions: [],
      },
      execute,
    });
    let requests = 0;
    const { service, events, messages } = await harness(
      {
        async *stream() {
          if (requests++ === 0)
            yield { type: "tool-call", id: "step", name: "finish_work", input: {} };
          else
            yield { type: "thinking-delta", text: "working" };
          yield { type: "completed" };
        },
      },
      undefined,
      undefined,
      undefined,
      new ToolExecutor(registry, async () => true, new Set()),
    );
    await service.start(input);
    const status = succeeds ? "completed" : "failed";
    await waitFor(() => events.some((event) => event.type === `run.${status}`));
    expect(requests).toBe(2);
    expect(execute).toHaveBeenCalledOnce();
    expect(await messages()).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: "tool", toolCallId: "step" }),
    ]));
    expect((await messages()).at(-1)).toMatchObject({ outcome: status });
  });

  it("projects a terminal failure when disk writes remain unavailable", async () => {
    const adapter: ModelAdapter = {
      async *stream() {
        yield { type: "text-delta", text: "partial" };
        yield { type: "completed" };
      },
    };
    const { service, events } = await harness(adapter, undefined, {
      finishRun: true,
    });
    await service.start(input);
    await waitFor(() =>
      events.some(
        (event) =>
          event.type === "run.failed" && event.message === RUN_SAVE_MESSAGES.failed,
      ),
    );
    expect(await service.list()).toMatchObject([
      {
        sessionId,
        status: "failed",
        error: RUN_SAVE_MESSAGES.failed,
      },
    ]);
  });

  it("persists provider usage from exhausted interrupted-stream recovery", async () => {
    const prefix = "a".repeat(40);
    let calls = 0;
    const adapter: ModelAdapter = {
      async *stream() {
        calls++;
        const text = calls === 1 ? prefix : prefix + "bc".slice(0, calls - 1);
        yield { type: "text-delta", text };
        throw new ModelStreamInterruptedError(
          "text-partial",
          "connection lost",
          { inputTokens: calls * 10, outputTokens: calls + 1 },
        );
      },
    };
    const { service, events, messages } = await harness(adapter);
    await service.start(input);
    await waitFor(() => events.some((event) => event.type === "run.failed"));
    expect(calls).toBe(3);
    expect(events.at(-1)).toMatchObject({
      type: "run.failed",
      message: expect.stringContaining(
        "MODEL_STREAM_INTERRUPTED(text-partial)",
      ),
    });
    expect((await messages())[1]).toMatchObject({
      outcome: "failed",
      metrics: {
        usageSource: "provider",
        usage: { inputTokens: 60, outputTokens: 9 },
      },
    });
  });
});

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("Timed out waiting for run event");
}
