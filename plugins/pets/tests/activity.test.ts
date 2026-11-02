import test from "node:test";
import assert from "node:assert/strict";
import type { RunEvent } from "@anypal/contracts/run-execution";
import { PetRunActivity } from "../src/activity.ts";

test("aggregates concurrent runs and multiple pending inputs without exposing event contents", () => {
  const state = new PetRunActivity();
  const send = (type: string, runId: string, extra = {}) =>
    state.accept({ type, runId, sessionId: "s", ...extra } as RunEvent);
  assert.equal(send("run.started", "a"), "running");
  send("run.started", "b");
  send("run.input.wait", "a", { waiting: true, toolCallId: "first" });
  send("run.input.wait", "a", { waiting: true, toolCallId: "second" });
  assert.equal(
    send("run.input.wait", "a", { waiting: false, toolCallId: "first" }),
    "waiting",
  );
  assert.equal(send("run.completed", "b"), "waiting");
  assert.equal(
    send("run.input.wait", "a", { waiting: false, toolCallId: "second" }),
    "running",
  );
  assert.equal(send("run.failed", "a", { message: "secret" }), "failed");
  assert.equal(state.reset(), "idle");
});
test("seeds current work and waiting inputs, while historical terminal records stay idle", () => {
  const state = new PetRunActivity();
  assert.equal(
    state.seed([{ runId: "old", status: "completed" }] as never),
    "idle",
  );
  assert.equal(
    state.seed([
      { runId: "a", status: "running", awaitingInput: ["question"] },
      { runId: "b", status: "running" },
    ] as never),
    "waiting",
  );
  assert.equal(
    state.accept({
      type: "run.cancelled",
      runId: "a",
      sessionId: "s",
    } as RunEvent),
    "running",
  );
  assert.equal(
    state.accept({
      type: "run.completed",
      runId: "b",
      sessionId: "s",
    } as RunEvent),
    "review",
  );
});
