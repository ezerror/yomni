import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RunId, RunSnapshot, SessionId, StartRunInput } from "../src/domain";
import { RunSubmissions } from "../src/run-submissions";

let root: string;
const opened: RunSubmissions[] = [];
const failed = vi.fn();
const start = vi.fn(async (_input: StartRunInput) => ({ runId: "accepted" as RunId }));
const list = vi.fn(async (): Promise<RunSnapshot[]> => []);
const runs = { start, list };
const send: StartRunInput = {
  sessionId: "original" as SessionId, projectId: "project", content: "private message canary",
  selection: { profileId: "profile", model: "model", reasoningEffort: "none" },
  submissionId: "b7efb381-96e5-44fe-84a6-620813d51530",
  workspacePath: "C:/private-folder",
};
const caller = "source";
const row = {
  sessionId: send.sessionId, projectId: send.projectId, submissionId: send.submissionId,
  status: "completed", runId: "accepted", startMessageId: "first",
} as RunSnapshot;
function open() {
  const receipts = new RunSubmissions(root, failed);
  opened.push(receipts);
  return receipts;
}
function database() {
  return join(root, "run-submissions.sqlite");
}
beforeEach(async () => {
  vi.clearAllMocks();
  root = await mkdtemp(join(tmpdir(), "yomni-submissions-"));
});
afterEach(async () => {
  for (const receipts of opened.splice(0)) receipts.close();
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
});

it.each([
  ["session", { sessionId: "next" as SessionId }],
  ["project", { projectId: "other" }],
  ["text", { content: "edited" }],
  ["model", { selection: { ...send.selection, model: "next" } }],
  ["attachments", { attachmentIds: ["file"] }],
  ["workspace", { workspacePath: "C:/another" }],
  ["workspace kind", { workspaceResource: "other-kind" }],
  ["WSL", { workspacePath: "//wsl.localhost/fixture/home" }],
  ["SSH", { workspacePath: "ssh://fixture/project" }],
] as const)("refuses reuse with changed %s during admission and after reopening", async (_label, changed) => {
  const delayed = Promise.withResolvers<{ runId: RunId }>();
  start.mockReturnValueOnce(delayed.promise);
  const receipts = open();
  const launched = receipts.start(caller, send, runs);
  try {
    await expect(receipts.start(caller, { ...send, ...changed }, runs))
      .rejects.toMatchObject({ code: "CONFLICT" });
    await expect(open().start(caller, { ...send, ...changed }, runs))
      .rejects.toMatchObject({ code: "CONFLICT" });
  } finally {
    delayed.resolve({ runId: "accepted" as RunId });
  }
  await launched;
  await expect(open().start(caller, { ...send, ...changed }, runs))
    .rejects.toMatchObject({ code: "CONFLICT" });
  expect(start).toHaveBeenCalledTimes(1);
  expect(list).not.toHaveBeenCalled();
});

it("shares one admission, refuses an unproved second owner, then returns the exact persisted answer", async () => {
  const owner = open();
  const delayed = Promise.withResolvers<{ runId: RunId }>();
  start.mockReturnValueOnce(delayed.promise);
  const original = owner.start(caller, send, runs);
  const repeat = owner.start(caller, { ...send,
    selection: { reasoningEffort: "none", model: "model", profileId: "profile" },
  }, runs);
  try {
    await expect(open().start(caller, send, runs)).rejects.toThrow(/unconfirmed/);
  } finally {
    delayed.resolve({ runId: "accepted" as RunId });
  }
  expect(await Promise.all([original, repeat])).toEqual([{ runId: "accepted" }, { runId: "accepted" }]);
  expect(await open().start(caller, send, runs)).toEqual({ runId: "accepted" });
  expect(start).toHaveBeenCalledTimes(1);
  expect(list).toHaveBeenCalledTimes(1);
  const file = await readFile(database());
  for (const literal of [send.content, send.workspacePath!, send.sessionId, send.submissionId!])
    expect(file.includes(literal)).toBe(false);
});

it.each([
  ["not activated", [{ ...row, status: "starting" }]],
  ["not found", []],
  ["unrelated", [{ ...row, submissionId: "other" }]],
  ["no starting message", [{ ...row, startMessageId: undefined }]],
  ["ambiguous", [row, { ...row, runId: "duplicate" }]],
  ["another conversation", [{ ...row, sessionId: "elsewhere" }]],
] as const)("does not repeat a lost delivery with %s journal evidence", async (_name, journal) => {
  start.mockRejectedValueOnce(new Error("lost reply"));
  await expect(open().start(caller, send, runs)).rejects.toThrow("lost reply");
  list.mockResolvedValueOnce([...journal] as RunSnapshot[]);
  await expect(open().start(caller, send, runs)).rejects.toThrow(/unconfirmed/);
  list.mockResolvedValueOnce([row]);
  expect(await open().start(caller, send, runs)).toEqual({ runId: "accepted" });
  expect(await open().start(caller, send, runs)).toEqual({ runId: "accepted" });
  expect(start).toHaveBeenCalledTimes(1);
  expect(list).toHaveBeenCalledTimes(2);
});

it("keeps caller boundaries and does not coalesce unlabelled or equal new messages", async () => {
  const receipts = open();
  const { submissionId: _id, ...plain } = send;
  for (const source of [caller, "other"]) await receipts.start(source, send, runs);
  for (const message of [plain, plain, { ...send, submissionId: "fresh" }]) await receipts.start(caller, message, runs);
  expect(start).toHaveBeenCalledTimes(5);
});

it("refuses before dispatch when reservation storage cannot open", async () => {
  await writeFile(database(), "not sqlite");
  await expect(open().start(caller, send, runs)).rejects.toMatchObject({ source: "run-submission-storage" });
  expect(start).not.toHaveBeenCalled();
  expect(failed).toHaveBeenCalledOnce();
  expect(await readFile(database(), "utf8")).toEqual("not sqlite");
});

it("retains the reservation on a completion write failure and heals it from the activated journal", async () => {
  start.mockImplementationOnce(async () => {
    const db = new DatabaseSync(database());
    try {
      db.exec("CREATE TRIGGER fail BEFORE UPDATE ON submissions BEGIN SELECT RAISE(ABORT, 'busy'); END");
    } finally { db.close(); }
    return { runId: "accepted" as RunId };
  });
  expect(await open().start(caller, send, runs)).toEqual({ runId: "accepted" });
  expect(failed).toHaveBeenCalledOnce();
  const db = new DatabaseSync(database());
  try { db.exec("DROP TRIGGER fail"); } finally { db.close(); }
  list.mockResolvedValueOnce([row]);
  expect(await open().start(caller, send, runs)).toEqual({ runId: "accepted" });
  expect(await open().start(caller, send, runs)).toEqual({ runId: "accepted" });
  expect(start).toHaveBeenCalledOnce();
  expect(list).toHaveBeenCalledOnce();
});
