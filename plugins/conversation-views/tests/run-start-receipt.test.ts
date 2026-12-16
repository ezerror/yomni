import { expect, it, vi } from "vitest";
import { RemoteHostError, type SessionId } from "@yomni/contracts";
import type { ConversationWorkflowSnapshot } from "@yomni/contracts/conversation-workflow";
import type { RunExecutionClient } from "@yomni/plugin-sdk/run-execution";
import { createConversationView } from "../ui/features/chat/conversation-view";
import {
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
function delivery(initial?: ConversationWorkflowSnapshot) {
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
