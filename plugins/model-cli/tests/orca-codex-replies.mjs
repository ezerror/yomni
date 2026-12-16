import assert from "node:assert/strict";

// Drive Orca's dispatcher with one pending call. Compare routing decisions,
// independent of the different error and event projections in the two clients.
export async function compareCodexReplies(upstream, local) {
  const { createCodexAppServerRecordDispatcher } =
    await upstream.import("/src/main/codex/app-server/codex-app-server-record-dispatch.ts");
  const { rpcDestination } = await local.import("/src/transport/stdio-rpc.ts");
  function dispatch(frame) {
    let route;
    const dispatcher = createCodexAppServerRecordDispatcher({
      handlers: {
        onServerRequest: ({ id }) => { route = ["request", id]; },
        onNotification: method => { route = ["notification", method]; },
      },
      onProtocolFailure: error => { throw error; },
      writeResponse: () => assert.fail("unexpected write"),
    });
    dispatcher.addPending(1, {
      method: "thread/resume",
      resolve: () => { route = ["response", 1]; },
      reject: () => { route = ["response", 1]; },
    });
    dispatcher.dispatch(frame);
    return route;
  }
  const request = "item/commandExecution/requestApproval";
  const events = [
    ...["1", "01", "1e0", true, [1], {}, null, 1].flatMap(id => [
      { id, result: { thread: "a" } }, { id, error: { message: "failed" } },
    ]),
    ...[1, "1", "other", 0].map(id => ({ id, method: request })),
    { method: "turn/completed" }, { params: { threadId: "a" } },
  ];
  for (const frame of events) {
    const destination = rpcDestination(frame);
    const actual = typeof destination === "number" ? ["response", destination] :
      destination === "incoming" ? frame.id === undefined ? ["notification", frame.method] : ["request", frame.id] :
      undefined;
    assert.deepEqual(actual, dispatch(frame), JSON.stringify(frame));
  }
  const divergent = [
    [{ id: 1, method: false, result: {} }, ["response", 1]],
    [{ id: 1, params: {} }, ["response", 1]],
    [{ id: null, method: "turn/completed" }, ["notification", "turn/completed"]],
    [{ id: [], method: request }, ["notification", request]],
  ];
  for (const [frame, expected] of divergent) {
    assert.deepEqual(dispatch(frame), expected);
    assert.equal(rpcDestination(frame), undefined);
  }
  return { matched: events.length, malformedIgnoredByYomni: divergent.length };
}
