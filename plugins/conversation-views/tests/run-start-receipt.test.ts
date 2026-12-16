import { expect, it, vi } from "vitest";
import { RemoteHostError, type SessionId } from "@yomni/contracts";
import type { ConversationWorkflowSnapshot } from "@yomni/contracts/conversation-workflow";
import type { RunExecutionClient } from "@yomni/plugin-sdk/run-execution";
import { createConversationView } from "../ui/features/chat/conversation-view";
import {
  beginContinuation,
  RefusedStart,
  confirmSubmittedStart,
  UnconfirmedStart,
  findStartReceipt,
  observeRunStart,
  runStartErrorKey,
} from "../ui/features/chat/run-start-receipt";

const target = { id: "session" as SessionId, projectId: "project" };
const attempt = "d4d82591-a5b4-4922-b574-5611c133c748";
const original = {
  projectId: "project",
  sessionId: target.id,
  submissionId: attempt,
  runId: "original-run",
  startMessageId: "message",
};
function fixture(...rows: unknown[]) {
  const list = vi.fn(async () => rows);
  const withScope = vi.fn(() => ({ list }) as unknown as RunExecutionClient);
  return { list, withScope };
}
function snapshot(changes = {}, scope = {}) {
  return {
    ...target,
    ...scope,
    run: { ...original, status: "running", ...changes },
  } as unknown as ConversationWorkflowSnapshot;
}
function delivery(initial?: ConversationWorkflowSnapshot, signal?: AbortSignal) {
  const view = createConversationView();
  if (initial) view.publish(initial, true, true);
  const subscribe = view.subscribe;
  const stop = vi.fn();
  vi.spyOn(view, "subscribe").mockImplementation((listener) => {
    const off = subscribe(listener);
    return () => {
      off();
      stop();
    };
  });
  const report = {
    recovered: vi.fn(),
    rejected: vi.fn(() => new Error("Unconfirmed")),
    lookupFailed: vi.fn(),
  };
  const service = fixture();
  const request = Promise.withResolvers<{ runId: string }>();
  const changes = new Set<(id: SessionId) => void>();
  const done = observeRunStart(request.promise, {
    view,
    runs: service,
    target,
    submissionId: attempt,
    changes,
    ...(signal ? { signal, waitForActivation: true } : {}),
    ...report,
  });
  return { view, request, done, report, stop, service, changes };
}
it("resolves a new draft from its own changes and coalesces updates during a pending query", async () => {
  const { changes, service, request, done } = delivery();
  const notify = (id: SessionId) => changes.forEach((listener) => listener(id));
  const query = Promise.withResolvers<unknown[]>();
  service.list
    .mockReturnValueOnce(query.promise)
    .mockResolvedValueOnce([original]);
  notify("another" as SessionId);
  expect(service.list).not.toHaveBeenCalled();
  notify(target.id);
  notify(target.id);
  notify(target.id);
  expect(service.list).toHaveBeenCalledOnce();
  query.resolve([]);
  expect(await done).toEqual({ runId: original.runId });
  expect(service.list).toHaveBeenCalledTimes(2);
  expect(changes.size).toBe(0);
  request.resolve({ runId: original.runId });
});
it("does not issue a second query for a view already refreshed by the change feed", async () => {
  const { changes, service, request, done } = delivery(
    snapshot({ submissionId: "old" }),
  );
  changes.forEach((listener) => listener(target.id));
  request.resolve({ runId: "direct" });
  expect(await done).toEqual({ runId: "direct" });
  expect(service.list).not.toHaveBeenCalled();
  expect(changes.size).toBe(0);
});
it("allows the next input on journal confirmation and ignores a late rejection after the next run", async () => {
  const { view, request, done, report, stop, service } = delivery();
  view.publish(snapshot({ status: "completed" }), false, false);
  expect(await done).toEqual({ runId: original.runId });
  expect(stop).toHaveBeenCalledOnce();
  view.publish(snapshot({ submissionId: "next", runId: "new" }), false, true);
  request.reject(new Error("delayed ipc failure"));
  await vi.waitFor(() => expect(report.recovered).toHaveBeenCalledOnce());
  expect(service.list).not.toHaveBeenCalled();
  expect(report.rejected).not.toHaveBeenCalled();
  expect(view.getSnapshot().active?.run?.runId).toBe("new");
});
it("uses a matching view already published before the listener attached", async () => {
  const { request, done, stop, service } = delivery(snapshot());
  expect(await done).toEqual({ runId: original.runId });
  request.resolve({ runId: original.runId });
  expect(stop).toHaveBeenCalledOnce();
  expect(service.list).not.toHaveBeenCalled();
});
it("ignores tentative, incomplete and unrelated updates and detaches on a direct response", async () => {
  const { view, request, done, stop, service, report } = delivery();
  for (const event of [
    snapshot({ status: "starting" }),
    snapshot({ startMessageId: undefined }),
    snapshot({ submissionId: "old" }),
    snapshot({}, { id: "another" }),
    snapshot({}, { projectId: "another" }),
  ])
    view.publish(event, true, false);
  request.resolve({ runId: "direct" });
  expect(await done).toEqual({ runId: "direct" });
  expect(stop).toHaveBeenCalledOnce();
  expect(service.list).not.toHaveBeenCalled();
  expect(report.recovered).not.toHaveBeenCalled();
});
it("keeps an observed acknowledgement even when the fallback lookup fails later", async () => {
  const { view, request, done, service, report } = delivery();
  const lookup = Promise.withResolvers<unknown[]>();
  service.list.mockReturnValueOnce(lookup.promise);
  request.reject(new Error("transport closed"));
  await vi.waitFor(() => expect(service.list).toHaveBeenCalledOnce());
  view.publish(snapshot(), false, true);
  expect(await done).toEqual({ runId: original.runId });
  lookup.reject(new Error("query closed"));
  await vi.waitFor(() => expect(report.recovered).toHaveBeenCalledOnce());
  expect(report.lookupFailed).toHaveBeenCalledOnce();
  expect(report.rejected).not.toHaveBeenCalled();
});
it("surfaces an unconfirmed request once and cleans up if no matching receipt exists", async () => {
  const { done, request, report, service, stop } = delivery();
  const failure = new Error("never dispatched");
  request.reject(failure);
  await expect(done).rejects.toThrow("Unconfirmed");
  expect(service.list).toHaveBeenCalledOnce();
  expect(report.rejected).toHaveBeenCalledWith(failure);
  expect(report.recovered).not.toHaveBeenCalled();
  expect(stop).toHaveBeenCalledOnce();
});
it.each(["view", "change", "abort"] as const)(
  "waits for the admitted send if its reply disappears before activation (%s)",
  async path => {
    const controller = new AbortController();
    const { request, done, service, report, changes, view, stop } = delivery(
      path === "view" ? snapshot({ submissionId: "old" }) : undefined, controller.signal,
    );
    const complete = vi.fn();
    const result = done.then(complete, error => complete(error.message));
    service.list.mockResolvedValueOnce([{ ...original, status: "starting" }]);
    request.reject(new Error("reply lost before activation"));
    await vi.waitFor(() => expect(service.list).toHaveBeenCalledOnce());
    expect(complete).not.toHaveBeenCalled();
    expect(report.rejected).not.toHaveBeenCalled();
    view.publish(snapshot({ status: "starting" }), true, false);
    view.publish(snapshot({ runId: "another" }), false, true);
    view.publish(snapshot({ submissionId: "new" }), false, true);
    await Promise.resolve();
    expect(complete).not.toHaveBeenCalled();
    if (path === "abort") {
      controller.abort(new Error("left project"));
      await result;
      expect(complete).toHaveBeenCalledExactlyOnceWith("left project");
      expect(report.recovered).not.toHaveBeenCalled();
    } else {
      if (path === "view") {
        view.publish(snapshot({ status: "completed" }), false, true);
      } else {
        view.publish(null, true, false);
        service.list.mockResolvedValueOnce([{ ...original, status: "running" }]);
        changes.forEach(listener => listener(target.id));
      }
      await result;
      expect(complete).toHaveBeenCalledExactlyOnceWith({ runId: original.runId });
      expect(report.recovered).toHaveBeenCalledOnce();
    }
    expect(stop).toHaveBeenCalledOnce();
    expect(changes.size).toBe(0);
    expect(service.list).toHaveBeenCalledTimes(path === "change" ? 2 : 1);
  },
);

it("reconciles one scoped receipt even after the reply has finished", async () => {
  const service = fixture({ ...original, status: "completed" });
  expect(await findStartReceipt(service, target, attempt)).toEqual({
    runId: original.runId,
  });
  expect(service.withScope).toHaveBeenCalledWith({
    projectId: "project",
    sessionId: target.id,
  });
  expect(service.list).toHaveBeenCalledTimes(1);
});
it.each([
  ["foreign session", [{ ...original, sessionId: "other" }]],
  ["foreign project", [{ ...original, projectId: "other" }]],
  ["another send", [{ ...original, submissionId: "other" }]],
  ["no start input", [{ ...original, startMessageId: undefined }]],
  ["still starting", [{ ...original, status: "starting" }]],
  ["legacy run", [{ ...original, submissionId: undefined }]],
  ["conflicting receipts", [original, { ...original, runId: "another" }]],
  ["no admission", []],
] as const)("does not infer acceptance from %s", async (_reason, rows) => {
  const api = fixture(...rows);
  expect(await findStartReceipt(api, target, attempt)).toBeUndefined();
  expect(api.list).toHaveBeenCalledTimes(1);
});
it("maps start errors without displaying a transport failure or request content", () => {
  expect(runStartErrorKey(new Error("plugins:slot-call private input"))).toBe(
    "conversation.startUnconfirmed",
  );
  expect(
    runStartErrorKey(
      new RemoteHostError("CONFLICT", "run-hook", "private input", false),
    ),
  ).toBe("conversation.startHookRefused");
  expect(
    runStartErrorKey(
      new RemoteHostError("MODEL_UNAVAILABLE", "run", "private model", false),
    ),
  ).toBe("queue.chooseModel");
});

it.each(["journal", "reply", "refusal"] as const)(
  "releases the caller once, then reconciles a late %s for that exact dispatch",
  async (kind) => {
    vi.useFakeTimers();
    try {
      const { view, done, request, stop, report, changes } = delivery(snapshot({ submissionId: "old" }));
      const expired = vi.fn();
      const completed = vi.fn();
      const receipt = done.then(({ runId }) => ({ sessionId: target.id, runId }));
      const response = confirmSubmittedStart(receipt, "Check before retrying", expired)
        .then(completed, (cause: unknown) => { completed("unconfirmed"); return cause; });
      await vi.advanceTimersByTimeAsync(29_999);
      expect(completed).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(completed).toHaveBeenCalledWith("unconfirmed");
      const pending = await response;
      expect(pending).toBeInstanceOf(UnconfirmedStart);
      if (!(pending instanceof UnconfirmedStart)) throw new Error("Lost the pending message");
      expect(expired).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
      const next = delivery();
      const originalReceipt = { sessionId: target.id, runId: original.runId };
      view.publish(snapshot({ submissionId: "other" }), false, true);
      view.publish(snapshot({ status: "starting" }), false, true);
      expect(stop).not.toHaveBeenCalled();
      if (kind === "journal") {
        view.publish(snapshot({ status: "completed" }), false, true);
        request.reject(new Error("late failure"));
        expect(await pending.late).toEqual(originalReceipt);
        await vi.advanceTimersByTimeAsync(0);
        expect(report.rejected).not.toHaveBeenCalled();
      } else if (kind === "reply") {
        request.resolve(originalReceipt);
        expect(await pending.late).toEqual(originalReceipt);
      } else {
        request.reject(new Error("not submitted"));
        await expect(pending.late).rejects.toThrow("Unconfirmed");
      }
      expect(stop).toHaveBeenCalledOnce();
      expect(changes.size).toBe(0);
      expect(completed).toHaveBeenCalledOnce();
      expect(next.stop).not.toHaveBeenCalled();
      next.request.resolve({ runId: "second" });
      expect(await next.done).toEqual({ runId: "second" });
    } finally {
      vi.useRealTimers();
    }
  },
);

it("drops subscriptions on disposal even when both the reply and scoped lookup hang", async () => {
  const control = new AbortController();
  const { done, request, service, changes, report, stop } = delivery(undefined, control.signal);
  const lookup = Promise.withResolvers<unknown[]>();
  service.list.mockReturnValueOnce(lookup.promise);
  changes.forEach((listener) => listener(target.id));
  const reason = new UnconfirmedStart("Closed");
  control.abort(reason);
  expect(changes.size).toBe(0);
  await expect(done).rejects.toBe(reason);
  lookup.resolve([original]);
  request.reject(new Error("late transport failure"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(service.list).toHaveBeenCalledOnce();
  expect(report.rejected).not.toHaveBeenCalled();
  expect(stop).toHaveBeenCalledOnce();
});

it("clears the receipt timer on early confirmation or refusal", async () => {
  vi.useFakeTimers();
  try {
    const warn = vi.fn();
    const received = { sessionId: "session", runId: "run" };
    expect(await confirmSubmittedStart(Promise.resolve(received), "Unknown", warn)).toBe(received);
    await expect(confirmSubmittedStart(Promise.reject(new Error("refused")), "Unknown", warn))
      .rejects.toThrow("refused");
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(warn).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("only treats a failed reservation before dispatch as a local storage refusal", () => {
  expect(runStartErrorKey(new RemoteHostError("INVALID_STATE", "run-submission-storage", "private", true)))
    .toBe("conversation.startStorageUnavailable");
  expect(runStartErrorKey(new RemoteHostError("INVALID_STATE", "run-submission", "private", false)))
    .toBe("conversation.startUnconfirmed");
});

function continuation() {
  const service = fixture();
  const request = Promise.withResolvers<{ runId: string }>();
  const start = vi.fn(() => request.promise);
  const report = vi.fn();
  const attempt = beginContinuation(
    { ...service, start } as unknown as RunExecutionClient,
    target, "prior" as import("@yomni/contracts").RunId,
    { profileId: "local", model: "fixture", reasoningEffort: "none" },
    key => key, report,
  );
  return { ...service, start, request, report, attempt };
}

it.each(["active", "reply", "refusal", "missing"] as const)(
  "releases an interrupted continuation once and accepts only its own late %s", async kind => {
    vi.useFakeTimers();
    const { start, request, report, attempt } = continuation();
    try {
      const rejection = attempt.result.catch(cause => cause);
      await vi.advanceTimersByTimeAsync(0);
      const submitted = start.mock.calls[0] as unknown as [{ submissionId: string }];
      expect(submitted[0]).toMatchObject({ sessionId: target.id, resumeRunId: "prior", content: "" });
      const submissionId = submitted[0].submissionId;
      expect(submissionId).toMatch(/^[a-f0-9-]{36}$/);
      attempt.publish(snapshot({ submissionId: "other" }));
      attempt.publish(snapshot({ submissionId, status: "starting" }));
      await vi.advanceTimersByTimeAsync(30000);
      const timeout = await rejection as UnconfirmedStart;
      expect(timeout).toBeInstanceOf(UnconfirmedStart);
      expect(timeout.message).toBe("conversation.resumeUnconfirmed");
      expect(report).toHaveBeenCalledExactlyOnceWith("timeout");
      if (kind === "active" || kind === "reply") {
        if (kind === "active") {
          attempt.publish(snapshot({ submissionId, runId: "next" }));
          request.reject(new Error("closed after acceptance"));
        } else request.resolve({ runId: "next" });
        await expect(timeout.late).resolves.toEqual({ sessionId: target.id, runId: "next" });
        expect(report).toHaveBeenCalledWith("late");
      } else if (kind === "refusal") {
        request.reject(new RemoteHostError("MODEL_UNAVAILABLE", "run", "private", false));
        await expect(timeout.late).rejects.toBeInstanceOf(RefusedStart);
        await expect(timeout.late).rejects.toThrow("queue.chooseModel");
      } else {
        request.reject(new Error("private error"));
        await expect(timeout.late).rejects.toThrow("conversation.resumeUnconfirmed");
      }
      expect(start).toHaveBeenCalledOnce();
    } finally {
      attempt.detach();
      vi.useRealTimers();
    }
  },
);

it("recovers an interrupted continuation from a scoped receipt without replaying the original input", async () => {
  const { start, request, attempt, withScope, list, report } = continuation();
  await Promise.resolve();
  const [input] = start.mock.calls[0] as unknown as [{ submissionId: string }];
  list.mockResolvedValueOnce([{ ...original, submissionId: input.submissionId, status: "completed" }]);
  request.reject(new Error("lost reply"));
  await expect(attempt.result).resolves.toEqual({ sessionId: target.id, runId: original.runId });
  expect(withScope).toHaveBeenCalledWith({ projectId: "project", sessionId: "session" });
  expect(report).toHaveBeenCalledExactlyOnceWith("recovered");
  expect(start).toHaveBeenCalledOnce();
});

it("detaches an interrupted continuation when changing chats without looking up or submitting another turn", async () => {
  const { request, attempt, list, start } = continuation();
  await Promise.resolve();
  attempt.detach();
  request.reject(new Error("closed"));
  await expect(attempt.result).rejects.toThrow("conversation.resumeUnconfirmed");
  expect(list).not.toHaveBeenCalled();
  expect(start).toHaveBeenCalledOnce();
});

it.each([false, true])("keeps an exact late continuation after the transport closes before activation (timeout %s)", async expired => {
  vi.useFakeTimers();
  const { attempt, request, start, list, report } = continuation();
  try {
    const first = attempt.result.catch(cause => cause);
    await vi.advanceTimersByTimeAsync(0);
    const [{ submissionId }] = start.mock.calls[0] as unknown as [{ submissionId: string }];
    list.mockResolvedValueOnce([{ ...original, submissionId, status: "starting" }]);
    if (expired) await vi.advanceTimersByTimeAsync(30_000);
    request.reject(new Error("reply lost right before run.started"));
    const result = await first;
    const error = expired ? await result.late.catch((cause: unknown) => cause) : result;
    expect(error).toBeInstanceOf(UnconfirmedStart);
    expect(error.late).toBeInstanceOf(Promise);
    const accepted = vi.fn();
    void error.late.then(accepted);
    attempt.publish(snapshot({ submissionId, runId: "next", status: "starting" }));
    attempt.publish(snapshot({ submissionId, runId: "other" }, { id: "another" }));
    attempt.publish(snapshot({ submissionId, runId: "other" }, { projectId: "different" }));
    attempt.publish(snapshot({ submissionId: "unrelated" }));
    attempt.publish(snapshot({ submissionId, runId: "prior" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(accepted).not.toHaveBeenCalled();
    attempt.publish(snapshot({ submissionId, runId: "next", status: "completed" }));
    attempt.publish(snapshot({ submissionId, runId: "next", status: "completed" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(accepted).toHaveBeenCalledExactlyOnceWith({ sessionId: target.id, runId: "next" });
    expect(report.mock.calls.filter(([name]) => name === "late")).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(list).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledOnce();
  } finally {
    attempt.detach();
    vi.useRealTimers();
  }
});

it("drops late local observation when leaving the interrupted chat", async () => {
  const { attempt, request, start, report } = continuation();
  const first = attempt.result.catch(cause => cause);
  await Promise.resolve();
  const [{ submissionId }] = start.mock.calls[0] as unknown as [{ submissionId: string }];
  request.reject(new Error("closed"));
  const result = await first;
  expect(result.late).toBeInstanceOf(Promise);
  const detached = result.late.catch((cause: unknown) => cause);
  attempt.detach();
  attempt.publish(snapshot({ submissionId }));
  expect(await detached).toBeInstanceOf(UnconfirmedStart);
  expect(report).not.toHaveBeenCalledWith("late");
});
