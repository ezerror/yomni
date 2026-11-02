import { expect, test, vi } from "vitest";
import { NativeConversationRequests } from "../src/main/plugin-surfaces/native-conversation-requests";

const input = {
  projectId: "project",
  workbenchId: "plugin.canvas",
  workspaceKey: "canvas",
  content: "Summarize",
  references: [],
};
test("native handoff validates twice, requires same-parent claim and acknowledges accepted execution", async () => {
  const broker = new NativeConversationRequests(),
    validate = vi.fn(async () => {}),
    dispatch = vi.fn();
  const result = broker.request(1, input, validate, dispatch);
  await vi.waitFor(() => expect(dispatch).toHaveBeenCalledOnce());
  const request = dispatch.mock.calls[0]![0];
  expect(request).toMatchObject(input);
  expect(() => broker.claimedRequest(1, request.requestId)).toThrow(
    "unavailable",
  );
  expect(() => broker.complete(1, request.requestId)).toThrow("not claimed");
  await expect(broker.claim(2, request.requestId)).rejects.toThrow(
    "unavailable",
  );
  await broker.claim(1, request.requestId);
  expect(broker.claimedRequest(1, request.requestId)).toEqual(request);
  expect(() => broker.claimedRequest(2, request.requestId)).toThrow(
    "unavailable",
  );
  expect(validate).toHaveBeenCalledTimes(2);
  await expect(broker.claim(1, request.requestId)).rejects.toThrow(
    "unavailable",
  );
  const receipt = {
    sessionId: "native",
    runId: "accepted",
    messageId: "question",
  };
  broker.complete(1, request.requestId, undefined, receipt);
  expect(await result).toEqual(receipt);
  expect(() => broker.complete(1, request.requestId)).toThrow("unavailable");
});
test("native handoff preserves revocation and wrong-parent completion without sending", async () => {
  const broker = new NativeConversationRequests(),
    validate = vi.fn(async () => {}),
    dispatch = vi.fn();
  const result = broker.request(1, input, validate, dispatch);
  const rejection = expect(result).rejects.toThrow("revoked");
  await vi.waitFor(() => expect(dispatch).toHaveBeenCalledOnce());
  const request = dispatch.mock.calls[0]![0];
  expect(() => broker.complete(2, request.requestId, "foreign")).toThrow(
    "unavailable",
  );
  validate.mockRejectedValueOnce(new Error("revoked"));
  await expect(broker.claim(1, request.requestId)).rejects.toThrow("revoked");
  await rejection;
  const next = broker.request(1, input, validate, (request) =>
    broker.complete(1, request.requestId, "draft exists"),
  );
  await expect(next).rejects.toThrow("draft exists");
});
test("same-window requests remain independent without a default deadline and honour cancellation", async () => {
  vi.useFakeTimers();
  try {
    const broker = new NativeConversationRequests();
    const dispatch = vi.fn();
    const controller = new AbortController();
    const first = broker.request(1, input, async () => {}, dispatch);
    const second = broker.request(
      1,
      input,
      async () => {},
      dispatch,
      controller.signal,
    );
    const cancelled = expect(second).rejects.toThrow("source closed");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dispatch).toHaveBeenCalledTimes(2);
    const [a, b] = dispatch.mock.calls.map(([request]) => request);
    expect(a.requestId).not.toBe(b.requestId);
    controller.abort(new Error("source closed"));
    await cancelled;
    await expect(broker.claim(1, b.requestId)).rejects.toThrow("unavailable");
    await broker.claim(1, a.requestId);
    const receipt = { sessionId: "chat", runId: "run", messageId: "message" };
    broker.complete(1, a.requestId, undefined, receipt);
    await expect(first).resolves.toEqual(receipt);
  } finally {
    vi.useRealTimers();
  }
});
test("native handoff times out without automatic retry and cannot claim a late request", async () => {
  const broker = new NativeConversationRequests(10),
    dispatch = vi.fn();
  await expect(
    broker.request(1, input, async () => {}, dispatch),
  ).rejects.toThrow("do not automatically retry");
  await expect(
    broker.claim(1, dispatch.mock.calls[0]![0].requestId),
  ).rejects.toThrow("unavailable");
  await expect(
    broker.request(
      1,
      input,
      async () => {
        throw new Error("closed");
      },
      dispatch,
    ),
  ).rejects.toThrow("closed");
  expect(dispatch).toHaveBeenCalledOnce();
});
