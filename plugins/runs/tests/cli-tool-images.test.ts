import { expect, it, vi } from "vitest";
import type {
  AgentEvent, ChatMessage, DiagnosticEvent, RunEvent, RunId, SessionId,
} from "@yomni/contracts";
import type { AttachmentClient } from "@yomni/plugin-sdk/attachments";
import { RunExecutionService } from "../src/run-execution-service";
import { RunPersistence } from "../src/run-persistence";

const image = { mimeType: "image/png" as const, data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=" };
const content = Buffer.from(image.data, "base64");
const file = { id: "image-reference", name: "image-1.png", mimeType: image.mimeType, size: content.length };
const sessionId = "s" as SessionId;
const runId = "r" as RunId;

function fixture() {
  const events: RunEvent[] = [];
  const diagnostics: DiagnosticEvent[] = [];
  const upload = vi.fn<AttachmentClient["uploadMany"]>().mockResolvedValue([file]);
  const append = vi.fn(async (_id: string, _messages: readonly ChatMessage[]) => {});
  const terminal = { complete: vi.fn(), stop: vi.fn() };
  const run = vi.fn(async function* (): AsyncGenerator<AgentEvent> {
    const event = { type: "external-tool", name: "Screenshot", id: "shot" } as const;
    yield { ...event, status: "running" };
    yield { ...event, status: "completed", output: "done", images: [image] };
    yield { ...event, status: "completed", output: "duplicate", images: [image] };
    yield { type: "text-delta", text: "finished" };
    yield { type: "completed" };
  });
  const service = new RunExecutionService(
    {
      appendToolTurn: append, get: async () => ({}), updateRun: vi.fn(),
      closeInput: vi.fn(), updateRunDraft: vi.fn(),
    } as never,
    { publish: async event => { events.push(event); }, notify: vi.fn() },
    { resolve: async () => ({ run }), prepareTools: vi.fn(), closeTools: vi.fn(async () => {}) } as never,
    { steers: async () => [] },
    { enabled: false } as never,
    terminal,
    { get: () => ({ acceptingInput: true }), deactivate: vi.fn() } as never,
    async () => {}, async () => undefined, async () => {}, false,
    undefined, undefined, undefined,
    new RunPersistence(event => diagnostics.push(event)), upload,
  );
  const execute = () => service.execute(
    { sessionId, content: "test", selection: { model: "local", profileId: "test", reasoningEffort: "none" } },
    runId, [], { connection: { kind: "agent" } } as never, new AbortController(),
  );
  return { execute, upload, append, run, terminal, diagnostics, events };
}

it("uploads a completed native image once and reuses its reference on a lost checkpoint reply", async () => {
  const f = fixture();
  f.append.mockRejectedValueOnce(Object.assign(new Error("late"), { code: "ETIMEDOUT" }));
  await f.execute();
  expect(f.upload).toHaveBeenCalledExactlyOnceWith([
    { name: file.name, mimeType: file.mimeType, bytes: content },
  ]);
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.append).toHaveBeenCalledTimes(2);
  const pair = f.append.mock.calls[0]![1];
  expect(f.append.mock.calls[1]![1]).toBe(pair);
  expect(pair[1]).toMatchObject({ content: "done", outcome: "completed", attachments: [file] });
  expect(JSON.stringify([pair, f.events, f.diagnostics])).not.toContain(image.data);
  expect(f.events.filter(e => e.type === "tool.finished")).toMatchObject([
    { message: { attachments: [file] } },
  ]);
  expect(f.events.filter(e => e.type === "run.step.saved")).toMatchObject([
    { messages: [{ role: "assistant" }, { role: "tool", attachments: [file] }] },
  ]);
  expect(f.diagnostics.map(e => e.operation)).toEqual(["run.save.turn.image", "run.save.turn.image.recovered"]);
  expect(f.terminal.complete).toHaveBeenCalledOnce();
});

it("keeps a completed CLI result out of failure cleanup when storage refuses the write", async () => {
  const f = fixture();
  f.append.mockRejectedValue(Object.assign(new Error("full"), { code: "ENOSPC" }));
  await f.execute();
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.append).toHaveBeenCalledOnce();
  expect(f.append.mock.calls[0]![1][1]).toMatchObject({ content: "done", outcome: "completed" });
  expect(f.events.some(e => e.type === "tool.finished")).toBe(false);
  expect(f.terminal.stop).toHaveBeenCalledWith(expect.objectContaining({ status: "failed" }));
  expect(f.diagnostics).toMatchObject([{ operation: "run.save.turn.image", code: "ENOSPC" }]);
});

it("preserves inline evidence and reports an upload failure without rerunning the tool", async () => {
  const f = fixture();
  f.upload.mockRejectedValue(Object.assign(new Error("private-" + image.data), { code: "EIO" }));
  await f.execute();
  expect(f.upload).toHaveBeenCalledOnce();
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.append).toHaveBeenCalledOnce();
  expect(f.append.mock.calls[0]![1][1]).toMatchObject({ outcome: "completed", images: [image] });
  expect(f.diagnostics).toMatchObject([{ operation: "run.save.turn.image.upload", code: "EIO" }]);
  expect(JSON.stringify(f.diagnostics)).not.toContain(image.data);
  expect(f.terminal.complete).toHaveBeenCalledOnce();
});
