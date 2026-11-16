import { describe, expect, it } from "vitest";
import type { ToolContext } from "@yomni/plugin-sdk/agent";
import { FileChangeEvents } from "../src/change-events";

describe("file change publication", () => {
  it("skips publication without a scoped consumer and emits after one appears", () => {
    let available = false;
    const events = new FileChangeEvents(() => available);
    const received: unknown[] = [];
    const signal = new AbortController().signal;
    const dispose = events.service.events!.applied!.subscribe(
      (event) => received.push(event),
      {
        caller: "yomni.git",
        projectId: "project",
        sessionId: "session",
        depth: 1,
        signal,
      },
    );
    const context: ToolContext = {
      projectId: "project",
      sessionId: "session",
      runId: "run",
      toolCallId: "tool",
      signal,
    };
    const changes = [
      {
        path: "a.ts",
        target: "a.ts",
        before: null,
        after: "new",
        encoding: "utf8" as const,
      },
    ];
    events.publish(context, changes);
    expect(received).toEqual([]);
    available = true;
    events.publishPreview(context, { path: "a.ts", added: 2, removed: 0 });
    events.publish(context, changes);
    expect(received).toMatchObject([
      {
        type: "preview",
        runId: "run",
        toolCallId: "tool",
        path: "a.ts",
        added: 2,
      },
      {
        type: "change",
        runId: "run",
        path: "a.ts",
        before: null,
        after: "new",
      },
    ]);
    dispose();
  });
});
