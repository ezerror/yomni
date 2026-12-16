import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { RunSubmissions } from "../src/run-submissions";
import { RunContinuations } from "../src/run-continuations";
import { HostError } from "../src/host-error";
import type { Interruption } from "../src/continuation-offers";
import type { RunId, SessionId, StartRunInput } from "../src/domain";

const original = { sessionId: "a", projectId: "p", runId: "old", startedAt: "2026-12-15T19:30:00.000Z" };
const newer = { ...original, runId: "next", startedAt: "2026-12-15T19:30:00.001Z" };
const second = { ...original, sessionId: "b", runId: "b-turn" };
const input: StartRunInput = {
  projectId: "p", sessionId: "a" as SessionId, resumeRunId: "old" as RunId,
  content: "", selection: { profileId: "fixture", model: "fixture", reasoningEffort: "none" },
};
let root: string;
const handles = new Set<RunSubmissions>();
const report = vi.fn();
function open() {
  const submissions = new RunSubmissions(root, report);
  handles.add(submissions);
  return submissions.offers;
}
function close() {
  for (const entry of handles) entry.close();
  handles.clear();
}
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "yomni-continuation-"));
  vi.clearAllMocks();
});
afterEach(async () => {
  close();
  await rm(root, { recursive: true, force: true, maxRetries: 4 });
});
function chat(marker: Interruption) {
  return {
    id: marker.sessionId as SessionId, projectId: marker.projectId!,
    run: {
      version: 1 as const, status: "cancelled" as const, phase: "model" as const,
      runId: marker.runId as RunId, startedAt: marker.startedAt, updatedAt: marker.startedAt,
    },
  };
}

it.each(["selected", "all"])("does not report a retried failure as abandoned when dismissing %s", which => {
  const db = open();
  db.settle(db.begin(original)!, "refused");
  const first = { ...original, ...db.observe(original) };
  expect(first.state).toBe("refused");
  const held = db.begin(original)!;
  const items = [first];
  const other = { ...second, ...db.observe(second) };
  if (which === "all") items.push(other);
  const result = open().dismiss(items);
  expect(result.count).toBe(items.length);
  expect(result.abandoned.map(item => item.runId)).toEqual(which === "all" ? [second.runId] : []);
  expect(result.abandoned).toHaveLength(which === "all" ? 1 : 0);
  db.settle(held, "refused");
  expect(open().observe(original).state).toBe("hidden");
});

it("warns on dismissal only when an unconfirmed handoff might still be running", async () => {
  const launch = vi.fn(async () => { throw new Error("private transport marker"); });
  const runs = new RunContinuations(open(), async () => chat(original), report);
  await expect(runs.start(input, launch)).rejects.toThrow("private transport marker");
  close();
  const reopened = new RunContinuations(open(), async () => chat(original), report);
  const offered = await reopened.offer(original);
  expect(offered.state).toBe("unconfirmed");
  expect(await reopened.dismiss({ ...original, ...offered })).toEqual({ dismissed: true, unconfirmed: true });
  await expect(reopened.start(input, launch)).rejects.toMatchObject({ code: "CONFLICT" });
  expect(launch).toHaveBeenCalledTimes(1);
  expect((await readFile(join(root, "run-submissions.sqlite"))).includes("private transport marker")).toBe(false);
});

it("counts only unused offers among dismissed sessions and ignores repeated dismissal", () => {
  const db = open();
  const a = { ...original, ...db.observe(original) };
  const b = { ...second, ...db.observe({ ...second, runId: "second" }) };
  const active = db.begin(original)!;
  expect(db.dismiss([a, b])).toEqual({ count: 2, abandoned: [{ runId: "second", unconfirmed: false }] });
  expect(db.dismiss([a, b])).toEqual({ count: 0, abandoned: [] });
  expect(db.settle(active, "completed")).toBe(true);
  close();
  expect(open().observe(original).state).toBe("hidden");
});

it("only records a failed continuation for the operation that owns the reservation", () => {
  const db = open();
  const a = db.begin(original)!;
  const b = db.begin(second)!;
  expect(open().settle({ ...a, operation: b.operation }, "unconfirmed")).toBe(false);
  expect(db.observe(original).state).toBe("busy");
  expect(db.settle(a, "pending")).toBe(true);
  expect(db.observe(original).state).toBe("pending");
  expect(db.settle(b, "refused")).toBe(true);
  expect(db.observe(second).state).toBe("refused");
});

it.each(["refused", "unconfirmed"] as const)("can retire only the observed %s failure, never its later retry", outcome => {
  const db = open();
  db.settle(db.begin(original)!, outcome);
  const first = db.witness(original)!;
  db.settle(db.begin(original)!, outcome);
  const latest = db.witness(original)!;
  expect(latest).not.toBe(first);
  expect(open().supersede(original, first)).toBe(false);
  expect(open().observe(original).state).toBe(outcome);
  expect(db.supersede(original, latest)).toBe(true);
  expect(open().observe(original).state).toBe("hidden");
});

it("can retire only the observed pending interruption after a newer message", async () => {
  const db = open();
  const first = db.observe(original);
  const handover = Promise.withResolvers<{ runId: RunId }>();
  const runs = new RunContinuations(db, async () => chat(original), report);
  const { resumeRunId: _, ...ordinary } = input;
  const dispatch = runs.start({ ...ordinary, content: "new input" }, () => handover.promise);
  const next = open().observe(newer);
  handover.resolve({ runId: "other" as RunId });
  await dispatch;
  expect(db.observe(newer)).toEqual(next);
  expect(db.supersede(newer, first.witness)).toBe(false);
  expect(db.supersede(newer, next.witness)).toBe(true);
  expect(open().observe(newer).state).toBe("hidden");
});

it("keeps a reservation across competing rollback and completion callbacks", () => {
  const db = open();
  const held = db.begin(original)!;
  const other = open();
  expect(other.begin(original)).toBeUndefined();
  for (const result of ["pending", "completed"] as const) {
    expect(other.settle({ ...held, operation: "not-the-owner" }, result)).toBe(false);
    expect(other.observe(original).state).toBe("busy");
  }
  expect(db.settle(held, "pending")).toBe(true);
  expect(other.observe(original).state).toBe("pending");
});

it("keeps a dismissed newer interruption hidden through an older completion and another restart", () => {
  const db = open();
  const held = db.begin(original)!;
  const next = db.observe(newer);
  expect(next.state).toBe("busy");
  expect(open().dismiss([{ ...newer, ...next }])).toEqual({ count: 1, abandoned: [] });
  db.settle(held, "pending");
  close();
  const fresh = open();
  fresh.recover();
  expect(fresh.observe(newer).state).toBe("hidden");
  expect(fresh.observe(original).state).toBe("hidden");
});

it.each(["completed", "pending", "refused"] as const)(
  "keeps a newer interruption behind a reservation until the prior operation is %s", result => {
    const db = open();
    const held = db.begin(original)!;
    expect(open().observe(newer).state).toBe("busy");
    expect(open().begin(newer)).toBeUndefined();
    expect(db.settle(held, result)).toBe(true);
    expect(db.observe(newer).state).toBe("pending");
    const next = db.begin(newer)!;
    expect(open().settle(held, "refused")).toBe(false);
    expect(db.settle(next, "completed")).toBe(true);
    expect(db.observe(newer).state).toBe("hidden");
  });

it("fences late teardown records until a genuinely newer interruption arrives", () => {
  const db = open();
  const before = db.observe(original);
  expect(db.dismiss([{ ...original, ...before }]).count).toBe(1);
  close();
  const reopened = open();
  expect(reopened.observe(original).state).toBe("hidden");
  expect(reopened.observe({ ...original, runId: "same-time" }).state).toBe("hidden");
  const next = reopened.observe(newer);
  expect(next.state).toBe("pending");
  expect(reopened.observe(original).state).toBe("hidden");
  expect(reopened.dismiss([{ ...original, ...before }]).count).toBe(0);
  expect(reopened.observe(newer)).toEqual(next);
});

it("restores an in-flight attempt as uncertain after a host restart without sending it", async () => {
  const db = open();
  const lost = db.begin(original)!;
  close();
  const restarted = open();
  restarted.recover();
  const runs = new RunContinuations(restarted, async () => chat(original), report);
  expect((await runs.offer(original)).state).toBe("unconfirmed");
  expect(restarted.settle(lost, "completed")).toBe(false);
  restarted.recover();
  expect((await runs.offer(original)).state).toBe("unconfirmed");
});

it.each(["cancelled", "refused"] as const)(
  "retains the earlier uncertain continuation when a manual retry is %s before dispatch",
  async outcome => {
    const send = vi.fn(async () => { throw new Error("response lost"); });
    const runs = new RunContinuations(open(), async () => chat(original), report);
    await expect(runs.start(input, send)).rejects.toThrow("response lost");
    const before = await runs.offer(original);
    expect(before.state).toBe("unconfirmed");
    close();

    const db = open();
    db.recover();
    const reopened = new RunContinuations(db, async () => chat(original), report);
    const refused = vi.fn(async () => { throw new HostError("MODEL_UNAVAILABLE", "run", "offline", false); });
    if (outcome === "cancelled") {
      await expect(reopened.start(input, refused, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
      expect(refused).not.toHaveBeenCalled();
    } else {
      await expect(reopened.start(input, refused)).rejects.toMatchObject({ code: "MODEL_UNAVAILABLE" });
      expect(refused).toHaveBeenCalledOnce();
    }
    close();

    const after = new RunContinuations(open(), async () => chat(original), report);
    const offer = await after.offer(original);
    expect(offer.state).toBe("unconfirmed");
    expect(offer.witness).not.toBe(before.witness);
    expect((await after.dismiss({ ...original, ...before })).dismissed).toBe(false);
    expect(await after.dismiss({ ...original, ...offer })).toEqual({ dismissed: true, unconfirmed: true });
    expect(send).toHaveBeenCalledOnce();
  },
);

it("clears the uncertain continuation after an explicitly requested retry is confirmed", async () => {
  const runs = new RunContinuations(open(), async () => chat(original), report);
  await expect(runs.start(input, async () => { throw new Error("response lost"); })).rejects.toThrow();
  expect((await runs.offer(original)).state).toBe("unconfirmed");
  const send = vi.fn(async () => ({ runId: "retried" as RunId }));
  await expect(runs.start(input, send)).resolves.toEqual({ runId: "retried" });
  close();
  const reopened = new RunContinuations(open(), async () => chat(original), report);
  expect((await reopened.offer(original)).state).toBe("hidden");
  await expect(reopened.start(input, send)).rejects.toMatchObject({ code: "CONFLICT" });
  expect(send).toHaveBeenCalledOnce();
});

it("preserves an interrupted task after preflight denial and retracts only a never-started retry", async () => {
  const runs = new RunContinuations(open(), async () => chat(original), report);
  const denied = vi.fn(async () => { throw new HostError("MODEL_UNAVAILABLE", "run", "private model", false); });
  await expect(runs.start(input, denied)).rejects.toMatchObject({ code: "MODEL_UNAVAILABLE" });
  expect((await runs.offer(original)).state).toBe("refused");
  await expect(runs.start(input, denied, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
  expect(denied).toHaveBeenCalledOnce();
  expect((await runs.offer(original)).state).toBe("pending");
  await expect(runs.start(input, async () => ({ runId: "resumed" as RunId }))).resolves.toEqual({ runId: "resumed" });
  expect((await runs.offer(original)).state).toBe("hidden");
});

it("only permits dismissal for the current interruption in its original project", async () => {
  let current = original;
  const runs = new RunContinuations(open(), async () => chat(current), report);
  const previous = await runs.offer(original);
  expect((await runs.offer({ ...original, sessionId: "other" })).state).toBe("hidden");
  current = newer;
  expect((await runs.offer({ ...current, projectId: "other" })).state).toBe("hidden");
  expect((await runs.dismiss({ ...original, ...previous })).dismissed).toBe(false);
  expect((await runs.offer(newer)).state).toBe("pending");
});

it("keeps ordinary messages usable if the resume hint cannot be read", async () => {
  const db = open();
  const cause = new Error("interrupted hint unavailable");
  vi.spyOn(db, "witness").mockImplementationOnce(() => { throw cause; });
  const runs = new RunContinuations(db, async () => chat(original), report);
  const { resumeRunId: _, ...ordinary } = input;
  const launch = vi.fn(async () => ({ runId: "new-message" as RunId }));
  await expect(runs.start({ ...ordinary, content: "a different request" }, launch))
    .resolves.toEqual({ runId: "new-message" });
  expect(launch).toHaveBeenCalledOnce();
  expect(report).toHaveBeenCalledWith(cause, original.sessionId);
});
