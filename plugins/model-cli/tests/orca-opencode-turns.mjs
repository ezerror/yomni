import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

// Replay the original RPC conversations, including permission handshakes.
// Each send gets a fresh runtime and only the previous persisted binding.
// Fixtures are data. Never launch tools or use the recorded working directory.
export async function replayOpenCodeTurns(root, local, temp) {
  const { AcpRuntime } = await local.import("/src/protocols/acp-runtime.ts");
  const { openCodeActivity } = await local.import(
    "/src/protocols/opencode-activity.ts",
  );
  const { openCodeToolFormat } = await local.import(
    "/src/protocols/acp-tool-format.ts",
  );
  const results = [];
  for (const name of [
    "v1-tool",
    "v1-deny",
    "v1-stray-write",
    "v1-provider-error",
    "v1-subagent-hang",
    "v2-tool",
    "v2-stop",
    "v2-deny",
    "v2-reopen",
  ]) {
    const file = "opencode-" + name + ".jsonl";
    const data = await readFile(
      join(root, "src/main/acp/fixtures", file),
      "utf8",
    );
    const rows = data
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    const starts = rows.flatMap(({ direction, message }, i) =>
      direction === "out" && message.method === "session/prompt" ? [i] : [],
    );
    assert.equal(starts.length, name === "v2-reopen" ? 4 : 1);
    let binding;
    let loads = 0;
    const messages = [],
      stops = [];
    let previousEnd = -1;
    for (const start of starts) {
      const prompt = rows[start].message;
      const { sessionId } = prompt.params;
      const end = rows.findIndex(
        ({ direction, message }, i) =>
          i > start &&
          direction === "in" &&
          message.id === prompt.id &&
          !message.method,
      );
      assert.ok(end > start);
      const receipt = rows[end].message;
      const frames = rows.slice(start + 1, end);
      const text = prompt.params.prompt[0].text;
      const restored = rows.slice(previousEnd + 1, start);
      previousEnd = end;
      const stop = receipt.error ? "error" : receipt.result.stopReason;
      const expected = frames
        .map((r) => r.message.params?.update)
        .filter((u) => u?.sessionUpdate === "agent_message_chunk")
        .map((u) => u.content.text)
        .join("");
      let emit,
        answer,
        response,
        submitted = 0,
        cursor = 0,
        cancellations = 0;
      const user = new AbortController();
      const rpc = {
        subscribe(fn) {
          emit = fn;
          return () => {};
        },
        close() {},
        notify(method, params) {
          assert.equal(method, "session/cancel");
          assert.equal(params.sessionId, sessionId);
          cancellations++;
        },
        reply(id, result) {
          answer({ id, result });
        },
        reject(id) {
          answer({ id, rejected: true });
        },
        async request(method, params) {
          if (method === "initialize")
            return {
              protocolVersion: 1,
              agentCapabilities: { loadSession: true },
            };
          if (method === "session/new") {
            assert.equal(stops.length, 0);
            return { sessionId };
          }
          assert.equal(params.sessionId, sessionId);
          if (method === "session/load") {
            loads++;
            for (const { direction, message } of restored) {
              if (direction === "in" && message.method === "session/update")
                emit(message);
            }
            return { sessionId };
          }
          assert.equal(method, "session/prompt");
          assert.equal(
            params.prompt[0].text,
            stops.length ? text : "user: " + text,
          );
          submitted++;
          for (; cursor < frames.length; cursor++) {
            const { direction, message } = frames[cursor];
            if (direction === "out" && message.method === "session/cancel") {
              // Let previously received deltas reach the consumer before stop.
              await new Promise((resolve) => setImmediate(resolve));
              user.abort();
              continue;
            }
            assert.equal(direction, "in");
            if (message.method === "session/update") {
              emit(message);
              continue;
            }
            assert.ok(
              ["session/request_permission", "fs/write_text_file"].includes(
                message.method,
              ),
            );
            response = frames[++cursor];
            assert.equal(response.direction, "out");
            const promise = new Promise((resolve) => {
              answer = resolve;
            });
            if (message.method === "fs/write_text_file") {
              // A file outside the isolated project is refused without writing.
              assert.equal(message.params.path, "/workspace/project/edit.txt");
            }
            emit(message);
            const reply = await promise;
            assert.equal(reply.id, response.message.id);
            if (response.message.error) assert.equal(reply.rejected, true);
            else assert.deepEqual(reply.result, response.message.result);
          }
          if (receipt.error) throw new Error(receipt.error.message);
          return receipt.result;
        },
      };
      const runtime = new AcpRuntime(
        () => rpc,
        {
          load: async () => structuredClone(binding),
          save: async (_, value) => {
            binding = structuredClone(value);
          },
          approve: async (input) =>
            input.type !== "acp-file-write" &&
            response.message.result.outcome.optionId === "once",
        },
        { model: "fixture", profileId: "fixture", reasoningEffort: "none" },
        { activity: openCodeActivity, toolFormat: openCodeToolFormat },
      );
      const events = [];
      messages.push({
        role: "user",
        id: String(start),
        content: text,
        createdAt: "",
      });
      let failure;
      try {
        for await (const event of runtime.run({
          sessionId: "chat",
          runId: String(start),
          messages,
          tools: [],
          workspacePath: temp,
          signal: AbortSignal.any([user.signal, AbortSignal.timeout(3000)]),
        }))
          events.push(event);
      } catch (error) {
        failure = error;
      }
      if (failure && stop === "end_turn") throw failure;
      assert.equal(submitted, 1, file);
      assert.equal(cursor, frames.length, file);
      assert.equal(cancellations, user.signal.aborted ? 1 : 0);
      if (stop === "error")
        assert.match(String(failure), /CAPTURE_PROVIDER_400/);
      if (stop === "cancelled")
        assert.match(
          String(failure),
          user.signal.aborted ? /Abort/ : /cancelled/,
        );
      assert.equal(
        Boolean(binding.pending),
        stop === "error",
        file + " " + stop,
      );
      assert.equal(
        events.filter((e) => e.type === "completed").length,
        stop === "end_turn" ? 1 : 0,
      );
      assert.equal(
        events
          .filter((e) => e.type === "text-delta")
          .map((e) => e.text)
          .join(""),
        expected,
        file,
      );
      stops.push(stop);
    }
    assert.equal(loads, starts.length - 1);
    assert.equal(previousEnd, rows.length - 1);
    if (name === "v2-reopen")
      assert.deepEqual(stops, [
        "end_turn",
        "cancelled",
        "cancelled",
        "end_turn",
      ]);
    results.push({ file, frames: rows.length, stops, loads });
  }
  return results;
}
