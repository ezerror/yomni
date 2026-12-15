import { expect, it } from "vitest";
import {
  ModelRequestFailedError,
  ModelStreamInterruptedError,
  type DiagnosticEvent,
  type RunEvent,
} from "@yomni/contracts";
import { runDiagnostics } from "../src/run-diagnostics";
import { RunPersistence } from "../src/run-persistence";

it("correlates commands, images and model failures without saving arguments or output", () => {
  const rows: DiagnosticEvent[] = [];
  const scopes: string[] = [];
  const accept = runDiagnostics((event, id) => {
    rows.push(event);
    scopes.push(id);
  });
  const send = (event: object) =>
    accept({
      ...event,
      sessionId: "fixture-session",
      runId: "fixture-run",
    } as RunEvent);
  send({ type: "run.started" });
  send({
    type: "tool.finished",
    message: {
      content: "PRIVATE command",
      outcome: "failed",
      commandOutcome: { exitCode: 2, durationMs: 33 },
    },
  });
  send({
    type: "tool.finished",
    message: {
      content: "PRIVATE data",
      images: [{ data: "PRIVATE", mimeType: "image/png" }],
    },
  });
  send({
    type: "tool.finished",
    message: {
      content: JSON.stringify({
        error: { code: "EACCES", message: "PRIVATE" },
      }),
    },
  });
  send({ type: "run.failed", message: "MODEL_CONNECTION_RATE_LIMIT" });
  expect(rows).toMatchObject([
    { operation: "run.started" },
    { operation: "tool.command.failed", exitCode: 2, durationMs: 33 },
    { operation: "tool.image.completed" },
    { operation: "tool.result.failed", code: "EACCES" },
    {
      operation: "run.failed",
      code: "MODEL_CONNECTION_RATE_LIMIT",
      durationMs: expect.any(Number),
    },
  ]);
  expect(new Set(scopes)).toEqual(new Set(["fixture-session"]));
  expect(JSON.stringify(rows)).not.toMatch(/PRIVATE|fixture-/);
});

it("distinguishes model rejection from a partial stream in concurrent runs", async () => {
  const rows = new Map<string | undefined, DiagnosticEvent>();
  const store = new RunPersistence((event, session) =>
    rows.set(session, event),
  );
  await Promise.all(
    ["a", "b"].map((session) =>
      store.within(session, async () => {
        await Promise.resolve();
        store.failure(
          "run.execution",
          session === "a"
            ? new ModelRequestFailedError("rejected", "PRIVATE", {
                httpStatus: 413,
                inputRejection: "payload-size",
              })
            : new ModelStreamInterruptedError(
                "tool-arguments-partial",
                "PRIVATE",
              ),
        );
      }),
    ),
  );
  expect(rows.get("a")).toMatchObject({
    code: "ModelRequestFailedError",
    status: 413,
    reason: "payload-size",
  });
  expect(rows.get("b")).toMatchObject({
    code: "ModelStreamInterruptedError",
    reason: "partial-tool-arguments",
  });
  expect(JSON.stringify([...rows.values()])).not.toContain("PRIVATE");
});
