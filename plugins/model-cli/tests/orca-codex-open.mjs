import assert from "node:assert/strict";

// Run both opening paths against the same scripted server, comparing the
// sequence of thread operations and the identity that receives the prompt.
export async function compareCodexOpening(upstream, local) {
  const { openCodexThread } = await upstream.import("/src/main/codex/structured/threads/codex-structured-thread-open.ts");
  const { CodexAppServerRequestError } = await upstream.import("/src/main/codex/app-server/codex-app-server-request-error.ts");
  const { CodexRuntime } = await local.import("/src/protocols/codex-runtime.ts");
  const { RpcRequestError } = await local.import("/src/transport/stdio-rpc.ts");
  const archived = "session t is archived. Unarchive first.";
  const missing = "no rollout found for thread id t";
  const samples = [
    {}, { wrong: true }, { message: archived }, { message: "thread t is archived" },
    { message: archived, code: -32000 }, { message: "thread other is archived" },
    { message: archived, restore: "no archived rollout found for thread id t" },
    { message: archived, restore: "cannot restore" }, { message: archived, again: missing },
    { message: archived, again: archived }, { message: archived, wrong: true },
    { message: missing }, { message: missing, unsaved: true },
    { message: missing, code: -32000, unsaved: true },
    { message: missing + "2", unsaved: true },
    { message: "thread t session storage not found", unsaved: true },
    { message: archived, again: missing, unsaved: true },
    { message: "thread another already has an active writer" },
    { message: "thread t already has an active writer", code: -32001 },
  ];
  async function run(ref, sample) {
    const calls = [];
    let resumed = false;
    let emit;
    const rpc = {
      subscribe(fn) { emit = fn; return () => {}; },
      close() {}, reject() {}, reply() {}, notify() {},
      async request(method, params) {
        if (method === "turn/start") {
          const turn = { id: "next", status: "completed" };
          emit({ method: "turn/completed", params: { threadId: params.threadId, turn } });
          return { turn };
        }
        calls.push([method, params.threadId ?? null]);
        const failure = method === "thread/unarchive" ? sample.restore :
          method === "thread/resume" ? (resumed ? sample.again : sample.message) : undefined;
        if (method === "thread/resume") resumed = true;
        if (failure) {
          const ErrorType = ref ? CodexAppServerRequestError : RpcRequestError;
          throw new ErrorType(method, sample.code ?? -32600, failure);
        }
        const wrong = method === "thread/unarchive" ? sample.wrongRestore : sample.wrong;
        return { thread: { id: method === "thread/start" ? "fresh" : wrong ? "other" : "t" } };
      },
    };
    let id = null;
    try {
      if (ref) {
        const opened = await openCodexThread(rpc, { cwd: ".", resumeThreadId: "t",
          supersedeIfUnsaved: !!sample.unsaved });
        id = opened.threadId;
      } else {
        const runtime = new CodexRuntime({
          connect: async () => rpc, approve: async () => false, save: async () => {},
          load: async () => ({ threadId: "t", lastMessageId: "one", ...(!sample.unsaved && { lastTurnId: "last" }) }),
        }, { profileId: "local", model: "m", reasoningEffort: "none" });
        const request = rpc.request;
        rpc.request = async (method, params) => {
          if (method === "turn/start") id = params.threadId;
          return request(method, params);
        };
        for await (const _event of runtime.run({
          sessionId: "s", runId: "r", tools: [], signal: AbortSignal.timeout(3000),
          messages: ["one", "two"].map(value => ({ role: "user", id: value, content: value, createdAt: "" })),
        })) { /* drain */ }
      }
    } catch (error) {
      if (!(error instanceof Error) || error instanceof TypeError || id !== null) throw error;
    }
    return { id, calls };
  }
  const expected = [], actual = [];
  for (const sample of samples) {
    expected.push(await run(true, sample));
    actual.push(await run(false, sample));
  }
  assert.deepEqual(actual, expected);
  // If even the unarchive receipt names a foreign thread, Yomni stops one
  // request earlier. Both clients must leave the message unsent.
  const wrongRestore = { message: archived, wrongRestore: true, wrong: true };
  const reference = await run(true, wrongRestore);
  const guarded = await run(false, wrongRestore);
  assert.equal(reference.id, null);
  assert.equal(guarded.id, null);
  assert.deepEqual(reference.calls, [["thread/resume","t"],["thread/unarchive","t"],["thread/resume","t"]]);
  assert.deepEqual(guarded.calls, reference.calls.slice(0, 2));
  return { samples: samples.length, resumed: expected.filter(r => r.id === "t").length,
    replaced: expected.filter(r => r.id === "fresh").length, earlierRefusal: 1 };
}
