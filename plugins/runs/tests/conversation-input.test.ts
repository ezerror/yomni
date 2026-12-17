import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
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
} from "@yomni/contracts";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import {
  ConversationRunBridge,
  type ConversationRunsPorts,
} from "../src/conversation-input";
import * as persistence from "../src/atomic-json";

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
  const path = await mkdtemp(join(tmpdir(), "yomni-external-runs-"));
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
  const cancel = vi.fn(async () => true);
  const uploaded = vi.fn(async () => [
    { id: "uploaded", name: "input.txt", mimeType: "text/plain", size: 1 },
  ]);
  const removed = vi.fn(async () => {});
  const resolve = vi.fn(async () => {});
  const ports = {
    conversations: { get: async () => stored.conversation },
    attachments: {
      uploadMany: uploaded,
      remove: removed,
      get: vi.fn(),
      bytes: vi.fn(),
    },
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
      isSessionBusy: async () => false,
    }),
    approvals: () => ({
      list: async () => [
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
    attachments: [{ name: "input.txt", bytes: [65] }],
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

it("refuses a changed transport message while the first submission is still checking availability", async () => {
  const f = await fixture();
  const checking = Promise.withResolvers<boolean>();
  const entered = Promise.withResolvers<void>();
  const owner = f.ports.runs();
  vi.spyOn(f.ports, "runs").mockReturnValue({
    ...owner,
    isSessionBusy: async () => {
      entered.resolve();
      return checking.promise;
    },
  });
  const first = f.bridge.submit(f.input, f.context);
  await entered.promise;
  const different = f.bridge.submit({ ...f.input, content: "Different" }, f.context);
  const identical = f.bridge.submit({ ...f.input }, f.context);
  const pending = Promise.allSettled([first, different, identical]);
  await new Promise<void>(resolve => setImmediate(resolve));
  checking.resolve(false);
  const results = await pending;
  expect(results.map(item => item.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
  expect(results[1]).toMatchObject({ reason: expect.objectContaining({ message: expect.stringContaining("different input") }) });
  expect(f.start).toHaveBeenCalledTimes(1);
  expect(f.uploaded).toHaveBeenCalledTimes(1);
});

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
  ).rejects.toThrow("scope");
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
  f.context = { ...f.context, ownerSignal: owner.signal };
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

it("returns native tool image references once without exporting question attachments or other runs", async () => {
  const f = await fixture();
  await f.bridge.submit(f.input, f.context);
  const createdAt = "2026-10-29T00:00:00Z";
  const file = { id: "native", name: "image-1.png", mimeType: "image/png", size: 5 };
  const toolCallId = runId + ":shot";
  f.stored.conversation = {
    ...f.stored.conversation,
    run: { ...f.stored.conversation.run!, status: "completed", startMessageId: "input", endMessageId: "final" },
    messages: [
      { id: "input", role: "user", content: "generate", createdAt },
      { id: "answer", role: "tool", content: "", createdAt, toolCallId: "question", sourceRunId: runId, attachments: [{ ...file, id: "answer" }] },
      { id: "wrong", role: "tool", content: "", createdAt, sourceRunId: "other" as RunId, toolCallId: "other:shot", attachments: [{ ...file, id: "other" }] },
      { id: "call", role: "assistant", content: "", createdAt, sourceRunId: runId, toolCalls: [{ id: toolCallId, name: "cli.Screenshot", input: {} }] },
      { id: "result", role: "tool", content: "", outcome: "completed", createdAt, sourceRunId: runId, toolCallId, attachments: [file] },
      { id: "legacy", role: "tool", content: "", createdAt, images: [{ mimeType: "image/png", data: Buffer.from("pixel").toString("base64") }] },
      { id: "final", role: "assistant", content: "done", createdAt },
    ],
  };
  const bytes = Buffer.from("pixel");
  vi.mocked(f.ports.attachments.bytes).mockResolvedValue({ bytes, mimeType: file.mimeType });
  const snapshot = await f.bridge.snapshot({ sessionId, runId }, f.context);
  expect(f.ports.attachments.bytes).toHaveBeenCalledExactlyOnceWith(file.id);
  expect(snapshot.attachments).toEqual([{ name: file.name, mimeType: file.mimeType, bytes: [...bytes] }]);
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
  vi.mocked(f.ports.attachments.bytes).mockResolvedValue({
    bytes: Buffer.from("file-result"),
    mimeType: "text/plain",
  });
  vi.mocked(f.ports.attachments.get).mockResolvedValue({
    id: "file",
    name: "output.txt",
    mimeType: "text/plain",
    size: 11,
    path: "private-owner-only",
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
