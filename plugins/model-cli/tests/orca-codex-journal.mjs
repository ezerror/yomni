import assert from "node:assert/strict";

export async function compareCodexJournal(upstream, local) {
  const base = "/src/main/codex/structured/journal/";
  const { CodexTurnFailures } = await upstream.import(
    base + "codex-turn-failures.ts",
  );
  const { CODEX_JOURNAL_ADMITTED } = await upstream.import(
    base + "codex-structured-journal-contracts.ts",
  );
  const { CodexTurnFailure } = await local.import(
    "/src/protocols/codex-turn-failure.ts",
  );
  const samples = [
    "unauthorized",
    "modelNotFound",
    "serverOverloaded",
    "policyCapacityUnavailable",
    "rateLimitExceeded",
    "flexUnavailable",
    "usageLimitExceeded",
    { responseTooManyFailedAttempts: { httpStatusCode: 429 } },
    ...[
      "httpConnectionFailed",
      "responseStreamConnectionFailed",
      "responseStreamDisconnected",
      "responseTooManyFailedAttempts",
    ].map((key) => ({ [key]: { httpStatusCode: 401 } })),
  ];
  const kinds = {
    MODEL_CONNECTION_AUTH: "notSignedIn",
    MODEL_CONNECTION_MODEL: "modelUnavailable",
    MODEL_CONNECTION_RATE_LIMIT: "usageLimitReached",
    MODEL_CONNECTION_UNAVAILABLE: "providerUnavailable",
  };
  let checks = 0;
  for (const codexErrorInfo of samples)
    for (const retry of [true, false]) {
      const observed = [];
      const reference = new CodexTurnFailures({
        activeTurn: () => null,
        append: (_thread, _payload, row) => {
          observed.push(row.body.failure?.kind);
          return CODEX_JOURNAL_ADMITTED;
        },
      });
      const candidate = new CodexTurnFailure(false);
      const quota = {
        rateLimits: {
          limitId: "codex",
          secondary: {
            usedPercent: 78,
            windowDurationMins: 10080,
            resetsAt: null,
          },
        },
      };
      const kind = "notification:account/rateLimits/updated";
      reference.observe(kind, quota);
      candidate.quota.observe(kind, quota);
      const event = {
        threadId: "thread",
        turnId: "turn",
        error: { codexErrorInfo, message: "fixture message" },
        willRetry: retry,
      };
      if (retry) {
        reference.observeRetry(event, "thread");
        candidate.observeRetry(event);
      }
      const terminal = retry
        ? {
            ...event,
            willRetry: false,
            error: { ...event.error, codexErrorInfo: "other" },
          }
        : event;
      reference.appendTerminal(
        "notification:error",
        terminal,
        terminal,
        "thread",
      );
      const diagnostic = candidate.diagnostic(terminal, "turn");
      assert(diagnostic);
      assert.equal(
        JSON.stringify(diagnostic).includes("fixture message"),
        false,
      );
      assert.deepEqual(
        observed,
        [kinds[diagnostic.code]],
        JSON.stringify(event),
      );
      checks++;
    }
  const { createCodexJournalTranslator } = await upstream.import(
    base + "codex-structured-journal-translation.ts",
  );
  const { agentJournalItemKey } = await upstream.import(
    "/src/shared/agent-session/journal/agent-session-journal-item-key.ts",
  );
  const { CodexTurnIdentity } = await local.import(
    "/src/protocols/codex-turn-identity.ts",
  );
  const { codexTurnMessages } = await local.import(
    "/src/protocols/codex-history-items.ts",
  );
  const rows = new Map();
  const translator = createCodexJournalTranslator({
    sink: {
      appendItem: (identity, body) =>
        rows.set(agentJournalItemKey(identity), body),
      appendTombstone: () => {},
      publish: () => {},
    },
  });
  const ids = new CodexTurnIdentity(),
    messages = new Map();
  const send = (method, params) =>
    translator.handle({
      type: "notification",
      sessionId: "session",
      threadId: "thread",
      method,
      params: { threadId: "thread", ...params },
    });
  for (let i = 0; i < 32; i++) {
    const turnId = "turn-" + i;
    const user = {
      type: "userMessage",
      id: "user-" + i,
      content: [{ type: "text", text: "request " + i }],
    };
    const item = { type: "agentMessage", id: "msg_0", text: "" };
    const text = "reply #" + i + "!";
    send("turn/started", { turn: { id: turnId } });
    send("item/completed", { turnId, item: user });
    send("item/started", { turnId, item });
    send("item/agentMessage/delta", { turnId, itemId: item.id, delta: text });
    send("item/completed", { turnId, item: { ...item, text } });
    send("turn/completed", { turn: { id: turnId, status: "completed" } });
    const turn = {
      id: turnId,
      status: "completed",
      items: [user, { ...item, text }],
    };
    for (const message of ids.append(turnId, codexTurnMessages(turn)))
      if (message.role === "assistant")
        messages.set(message.id, message.content);
  }
  translator.flush();
  assert.equal(rows.size, 32);
  assert.equal(messages.size, rows.size);
  for (const [i, answer] of [...messages.values()].entries()) {
    assert.equal(answer, "reply #" + i + "!");
    assert(
      JSON.stringify(rows.get("codex:thread:turn-" + i + ":1")).includes(
        answer,
      ),
    );
  }
  return { failures: checks, reusedReplyId: rows.size };
}
