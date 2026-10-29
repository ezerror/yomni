import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONVERSATION_RUNS_CONTRACT,
  CONVERSATION_INTERACTIONS_CONTRACT,
  RUN_QUESTIONS_CONTRACT,
  type Conversation,
  type ServiceCallContext,
  type RunId,
  type SessionId,
  type PluginContext,
} from "@anypal/contracts";
import { PluginRuntime, parsePluginManifest } from "@anypal/plugin-host";
import {
  ConversationRunBridge,
  conversationRunsSource,
  RUN_EXECUTE,
  RUN_OBSERVE,
  RUN_RESPOND,
  type ConversationRunsPorts,
} from "../src/main/plugins/embedded/conversation-runs";
import * as persistence from "../src/main/infrastructure/atomic-json";

const sessionId = "67b3bff2-18aa-498b-9447-93fb925168bc" as SessionId;
const runId = "359c66e1-8535-4d6e-9a4d-a6dff14444df" as RunId;
const folders: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    folders.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});
async function fixture() {
  const path = await mkdtemp(join(tmpdir(), "pal-external-runs-"));
  folders.push(path);
  const conversation = {
    id: sessionId,
    projectId: "p",
    messages: [],
    title: "Channel",
  } as unknown as Conversation;
  const stored = { conversation };
  const start = vi.fn(async () => {
    stored.conversation = {
      ...stored.conversation,
      run: {
        version: 1,
        runId,
        status: "running",
        phase: "model",
        startedAt: "2026-10-29T00:00:00Z",
        updatedAt: "2026-10-29T00:00:00Z",
      },
    };
    return { runId };
  });
  const cancel = vi.fn(() => true);
  const uploaded = vi.fn(async () => []);
  const removed = vi.fn(async () => {});
  const resolve = vi.fn(async () => {});
  const ports = {
    conversations: { get: async () => stored.conversation },
    attachments: { uploadMany: uploaded, remove: removed, get: vi.fn() },
    runs: () => ({
      start,
      cancel,
      list: async () => [
        {
          ...stored.conversation.run!,
          projectId: "p",
          sessionId,
          content: "Draft",
        },
      ],
      isSessionBusy: () => false,
    }),
    approvals: () => ({
      list: () => [
        {
          id: "approval",
          title: "Write file",
          sessionId,
          runId,
          call: { id: "tool", name: "write_file", input: {} },
        },
      ],
      resolve,
    }),
    project: (id: string) => {
      if (id !== "p") throw new Error("Project unavailable");
      return { id };
    },
    models: async () => [],
    receiptPath: join(path, "receipts.json"),
  } as unknown as ConversationRunsPorts;
  const bridge = new ConversationRunBridge(ports);
  await bridge.initialize();
  const context: ServiceCallContext = {
    caller: "example.channel",
    projectId: "p",
    sessionId,
    depth: 0,
    signal: new AbortController().signal,
  };
  const input = {
    sessionId,
    content: "Hello",
    selection: {
      profileId: "profile",
      model: "model",
      reasoningEffort: "default",
    },
    idempotencyKey: "platform-message-1",
  };
  return {
    bridge,
    ports,
    context,
    input,
    start,
    cancel,
    uploaded,
    removed,
    resolve,
    stored,
    path,
  };
}

it("deduplicates concurrent delivery and persisted transport replays without rerunning the model", async () => {
  const f = await fixture();
  expect(
    await Promise.all([
      f.bridge.submit(f.input, f.context),
      f.bridge.submit(f.input, f.context),
    ]),
  ).toEqual([{ runId }, { runId }]);
  expect(f.start).toHaveBeenCalledTimes(1);
  const restarted = new ConversationRunBridge(f.ports);
  await restarted.initialize();
  expect(await restarted.submit(f.input, f.context)).toEqual({ runId });
  expect(f.start).toHaveBeenCalledTimes(1);
  await expect(
    restarted.submit({ ...f.input, content: "Different message" }, f.context),
  ).rejects.toThrow("different input");
});

it("requires matching project, session and original caller for snapshots and cancellation", async () => {
  const f = await fixture();
  await f.bridge.submit(f.input, f.context);
  expect(
    await f.bridge.snapshot({ sessionId, runId }, f.context),
  ).toMatchObject({ status: "running", text: "Draft" });
  await expect(
    f.bridge.snapshot({ sessionId }, { ...f.context, caller: "other.plugin" }),
  ).rejects.toThrow("belongs");
  await expect(
    f.bridge.snapshot({ sessionId }, { ...f.context, projectId: "other" }),
  ).rejects.toThrow("Project unavailable");
  await expect(
    f.bridge.snapshot({ sessionId }, { ...f.context, sessionId: "other" }),
  ).rejects.toThrow("Bound");
  await f.bridge.stop({ sessionId, runId }, f.context);
  expect(f.cancel).toHaveBeenCalledWith(runId);
  f.stored.conversation = {
    ...f.stored.conversation,
    run: {
      ...f.stored.conversation.run!,
      runId: "8a276605-f52c-48cd-9b62-25af8596475a" as RunId,
    },
  };
  expect(await f.bridge.snapshot({ sessionId, runId }, f.context)).toEqual({
    status: "unknown",
    text: "",
    runId,
  });
  await expect(f.bridge.stop({ sessionId, runId }, f.context)).rejects.toThrow(
    "replaced",
  );
});

it("settles only a pending approval in the submitted exact run and never remembers an external decision", async () => {
  const f = await fixture();
  await f.bridge.submit(f.input, f.context);
  expect(
    await f.bridge.approvals({ sessionId, runId }, f.context),
  ).toMatchObject([{ id: "approval", kind: "approval" }]);
  await expect(
    f.bridge.respondApproval(
      { sessionId, runId, id: "approval", value: "maybe" },
      f.context,
    ),
  ).rejects.toThrow("approve or reject");
  await expect(
    f.bridge.respondApproval(
      { sessionId, runId, id: "approval", value: true },
      { ...f.context, caller: "other.plugin" },
    ),
  ).rejects.toThrow("belongs");
  expect(
    await f.bridge.respondApproval(
      { sessionId, runId, id: "approval", value: true },
      f.context,
    ),
  ).toBe(true);
  expect(f.resolve).toHaveBeenCalledWith("approval", true);
});

it("rolls back uploaded attachments and allows retry when the ordinary start pipeline rejects input", async () => {
  const f = await fixture();
  f.start.mockRejectedValueOnce(new Error("Model unavailable"));
  await expect(f.bridge.submit(f.input, f.context)).rejects.toThrow(
    "Model unavailable",
  );
  expect(f.removed).toHaveBeenCalled();
  expect(await f.bridge.submit(f.input, f.context)).toEqual({ runId });
  expect(f.start).toHaveBeenCalledTimes(2);
});

it("does not start or poison an in-memory message receipt when the initial receipt write fails", async () => {
  const f = await fixture();
  vi.spyOn(persistence, "writeJson").mockRejectedValueOnce(
    new Error("Disk unavailable"),
  );
  await expect(f.bridge.submit(f.input, f.context)).rejects.toThrow(
    "Disk unavailable",
  );
  expect(f.start).not.toHaveBeenCalled();
  expect(f.uploaded).not.toHaveBeenCalled();
  expect(await f.bridge.submit(f.input, f.context)).toEqual({ runId });
  expect(f.start).toHaveBeenCalledTimes(1);
});

it("cancels an accepted run when its completed receipt cannot be persisted and refuses replay after restart", async () => {
  const f = await fixture();
  const write = persistence.writeJson;
  vi.spyOn(persistence, "writeJson")
    .mockImplementationOnce(write)
    .mockRejectedValueOnce(new Error("Receipt save failed"));
  await expect(f.bridge.submit(f.input, f.context)).rejects.toThrow(
    "Receipt save failed",
  );
  expect(f.cancel).toHaveBeenCalledWith(runId);
  expect(f.removed).not.toHaveBeenCalled();
  const restarted = new ConversationRunBridge(f.ports);
  await restarted.initialize();
  await expect(restarted.submit(f.input, f.context)).rejects.toThrow(
    "unresolved",
  );
  expect(f.start).toHaveBeenCalledTimes(1);
});

it("removes rejected input attachments even if receipt rollback also encounters a disk error", async () => {
  const f = await fixture();
  const write = persistence.writeJson;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(persistence, "writeJson")
    .mockImplementationOnce(write)
    .mockRejectedValueOnce(new Error("Rollback save failed"));
  f.start.mockRejectedValueOnce(new Error("Model unavailable"));
  await expect(f.bridge.submit(f.input, f.context)).rejects.toThrow(
    "Model unavailable",
  );
  expect(f.removed).toHaveBeenCalledTimes(1);
});

it("keeps native runs alive after a successful short RPC and cancels only the exact run on consumer scope revocation", async () => {
  const f = await fixture();
  const owner = new AbortController();
  f.ports.ownerSignal = () => owner.signal;
  const call = new AbortController();
  await f.bridge.submit(f.input, { ...f.context, signal: call.signal });
  call.abort(new Error("Service channel closed"));
  expect(f.cancel).not.toHaveBeenCalled();
  f.stored.conversation = {
    ...f.stored.conversation,
    run: {
      ...f.stored.conversation.run!,
      runId: "8a276605-f52c-48cd-9b62-25af8596475a" as RunId,
    },
  };
  owner.abort();
  expect(f.cancel).toHaveBeenCalledExactlyOnceWith(runId);
  await f.bridge.close();
  expect(f.cancel).toHaveBeenCalledTimes(1);
});

it("cancels a run accepted after the submission call was cancelled without deleting its committed attachments", async () => {
  const f = await fixture();
  const call = new AbortController();
  let finish!: (value: { runId: RunId }) => void;
  f.start.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const submitted = f.bridge.submit(f.input, {
    ...f.context,
    signal: call.signal,
  });
  await vi.waitFor(() => expect(f.start).toHaveBeenCalledTimes(1));
  call.abort();
  finish({ runId });
  await expect(submitted).rejects.toThrow();
  expect(f.cancel).toHaveBeenCalledWith(runId);
  expect(f.removed).not.toHaveBeenCalled();
});

it("normalizes extensionless incoming images and returns generated media from only the submitted exact run", async () => {
  const f = await fixture();
  const png = [0x89, 0x50, 0x4e, 0x47, 1, 2];
  await f.bridge.submit(
    {
      ...f.input,
      attachments: [{ name: "image", mimeType: "image/png", bytes: png }],
    },
    f.context,
  );
  expect(f.uploaded).toHaveBeenCalledWith([
    { name: "image.png", bytes: Uint8Array.from(png) },
  ]);
  const outputPath = join(f.path, "output.txt");
  await writeFile(outputPath, "file-result");
  vi.mocked(f.ports.attachments.get).mockResolvedValue({
    id: "file",
    name: "output.txt",
    mimeType: "text/plain",
    size: 11,
    path: outputPath,
  });
  const createdAt = "2026-10-29T00:00:00Z";
  f.stored.conversation = {
    ...f.stored.conversation,
    run: {
      ...f.stored.conversation.run!,
      status: "completed",
      startMessageId: "input",
      endMessageId: "final",
    },
    messages: [
      {
        id: "old",
        role: "tool",
        content: "",
        createdAt,
        images: [
          {
            mimeType: "image/png",
            data: Buffer.from("old-image").toString("base64"),
          },
        ],
      },
      {
        id: "input",
        role: "user",
        content: "generate",
        createdAt,
        images: [
          {
            mimeType: "image/png",
            data: Buffer.from("user-image").toString("base64"),
          },
        ],
      },
      {
        id: "tool",
        role: "tool",
        content: "generated",
        createdAt,
        images: [
          {
            mimeType: "image/png",
            data: Buffer.from("current-image").toString("base64"),
          },
        ],
      },
      {
        id: "final",
        role: "assistant",
        content: "done",
        createdAt,
        attachments: [
          { id: "file", name: "output.txt", mimeType: "text/plain", size: 11 },
        ],
      },
    ],
  };
  const snapshot = await f.bridge.snapshot({ sessionId, runId }, f.context);
  expect(snapshot.text).toBe("done");
  expect(snapshot.attachments).toHaveLength(2);
  expect(
    snapshot.attachments?.map((file) => Buffer.from(file.bytes).toString()),
  ).toEqual(["file-result", "current-image"]);
});

it("routes external inputs and late question providers through the real plugin service registry", async () => {
  const f = await fixture();
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => f.path,
  );
  f.ports.ownerSignal = (owner, projectId) =>
    runtime.scopeSignal(owner, projectId);
  const source = conversationRunsSource(f.ports);
  runtime.add(source);
  const responded = vi.fn(async () => {});
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.questions",
      name: "Questions",
      apiVersion: 1,
      version: "1.0.0",
      main: "embedded",
      permissions: ["pal.runs.interact"],
      provides: { "example.questions.pending": RUN_QUESTIONS_CONTRACT },
      declarations: {
        provides: {
          access: [
            {
              id: "example.questions.list",
              title: "Read questions",
              description: "Read a bound run",
              scope: "conversation",
              effect: "read",
              target: {
                kind: "service-method",
                contract: RUN_QUESTIONS_CONTRACT.contract,
                operation: "list",
              },
            },
            {
              id: "example.questions.respond",
              title: "Answer questions",
              description: "Answer a bound run",
              scope: "conversation",
              effect: "write",
              target: {
                kind: "service-method",
                contract: RUN_QUESTIONS_CONTRACT.contract,
                operation: "respond",
              },
            },
          ],
        },
      },
    }),
    load: async () => ({
      activate: async () => ({
        services: {
          "example.questions.pending": {
            ...RUN_QUESTIONS_CONTRACT,
            methods: {
              list: {
                requiredPermissions: ["pal.runs.interact"],
                call: async (_input, context) => {
                  expect(context.caller).toBe("pal.app-runs");
                  return [
                    {
                      id: "question",
                      kind: "question",
                      title: "Choose",
                      choices: [{ id: "yes", title: "Yes" }],
                    },
                  ];
                },
              },
              respond: {
                requiredPermissions: ["pal.runs.interact"],
                call: responded,
              },
            },
          },
        },
      }),
    }),
  });
  let services: PluginContext["services"];
  const consumer = "example.channel";
  runtime.add({
    manifest: parsePluginManifest({
      id: consumer,
      name: "Channel",
      apiVersion: 1,
      version: "1.0.0",
      main: "embedded",
      permissions: [RUN_EXECUTE, RUN_OBSERVE, RUN_RESPOND],
      declarations: {},
      consumes: {
        runs: { ...CONVERSATION_RUNS_CONTRACT, autoBind: true },
        interactions: { ...CONVERSATION_INTERACTIONS_CONTRACT, autoBind: true },
      },
    }),
    load: async () => ({
      activate: async (context) => {
        services = context.services;
      },
    }),
  });
  const wanted = new Set(["pal.app-runs", consumer]);
  const scope = { projectId: "p", sessionId };
  try {
    await runtime.reconcile(wanted);
    expect(
      runtime
        .list()
        .every(
          (entry) => !wanted.has(entry.manifest.id) || entry.state === "active",
        ),
      JSON.stringify(runtime.list()),
    ).toBe(true);
    expect(await services!.runs!.call("start", f.input, scope)).toEqual({
      runId,
    });
    expect(
      await services!.interactions!.call("list", { sessionId, runId }, scope),
    ).toMatchObject([{ id: "approval" }]);
    wanted.add("example.questions");
    await runtime.reconcile(wanted);
    expect(
      runtime.list().every((entry) => entry.state === "active"),
      JSON.stringify(runtime.list()),
    ).toBe(true);
    expect(
      await services!.interactions!.call("list", { sessionId, runId }, scope),
    ).toMatchObject([{ id: "approval" }, { id: "question" }]);
    await services!.interactions!.call(
      "respond",
      { sessionId, runId, id: "question", value: "yes" },
      scope,
    );
    expect(responded).toHaveBeenCalled();
    expect(f.cancel).not.toHaveBeenCalled();
    const pinnedQuestions = runtime.serviceHandle(
      "pal.app-runs",
      "questions",
      "p",
    );
    wanted.delete("example.questions");
    await runtime.reconcile(wanted);
    expect(
      await services!.interactions!.call("list", { sessionId, runId }, scope),
    ).toMatchObject([{ id: "approval" }]);
    await expect(
      pinnedQuestions.call("list", { sessionId, runId }, scope),
    ).rejects.toThrow();
    expect(f.cancel).not.toHaveBeenCalled();
    wanted.add("example.questions");
    await runtime.reconcile(wanted);
    expect(
      await services!.interactions!.call("list", { sessionId, runId }, scope),
    ).toMatchObject([{ id: "approval" }, { id: "question" }]);
    expect(f.cancel).not.toHaveBeenCalled();
    wanted.delete(consumer);
    await runtime.reconcile(wanted);
    expect(f.cancel).toHaveBeenCalledWith(runId);
    await expect(
      services!.runs!.call("snapshot", { sessionId, runId }, scope),
    ).rejects.toThrow();
  } finally {
    await runtime.close();
  }
});
