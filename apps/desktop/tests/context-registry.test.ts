import { describe, it, expect } from "vitest";
import { ContextRegistry } from "../../../packages/agent-host/src/context-registry";

const request = () => ({
  sessionId: "s",
  runId: "r",
  projectId: "a",
  query: "build",
  maxChars: 5,
  signal: new AbortController().signal,
});

describe("plugin context", () => {
  it("enforces scope, owner and shared content budget", async () => {
    const registry = new ContextRegistry(
      (owner, project) => owner === "allowed" && project === "a",
    );
    registry.register("denied", [
      {
        provide: async () => {
          throw new Error("must not run");
        },
      },
    ]);
    registry.register("allowed", [
      {
        provide: async () => [
          { id: "one", text: "123456" },
          { id: "two", text: "ignored" },
        ],
      },
    ]);
    expect(await registry.collect(request())).toEqual([
      { owner: "allowed", id: "one", text: "12345" },
    ]);
  });
  it("discards an in-flight contribution after unregister", async () => {
    const registry = new ContextRegistry(() => true);
    let finish!: (value: { id: string; text: string }[]) => void;
    const dispose = registry.register("memory", [
      {
        provide: () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      },
    ]);
    const pending = registry.collect(request());
    dispose();
    finish([{ id: "stale", text: "old" }]);
    expect(await pending).toEqual([]);
  });
  it("continues after provider failure and propagates cancellation", async () => {
    const registry = new ContextRegistry(() => true);
    registry.register("broken", [
      {
        provide: async () => {
          throw new Error("db unavailable");
        },
      },
    ]);
    expect(await registry.collect(request())).toEqual([]);
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    await expect(
      registry.collect({ ...request(), signal: controller.signal }),
    ).rejects.toThrow("cancelled");
  });
});
