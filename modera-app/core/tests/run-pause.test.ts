import { expect, it, vi } from "vitest";
import { AgentLoop } from "./fixtures/default-agent";
import { ToolExecutor, ToolRegistry } from "@modera/agent-host";
import { RunPause } from "../apps/desktop/src/main/services/run-pause";
import type { RunId, SessionId } from "@modera/contracts";

it("supports withdrawing a request, pausing, resuming and cancelling a paused wait", async () => {
  const states: string[] = [];
  const pause = new RunPause(async (state) => {
    states.push(state);
  });
  const controller = new AbortController();
  await pause.request();
  await pause.resume();
  await pause.wait(controller.signal);
  expect(states).toEqual(["requested", "running"]);
  await pause.request();
  let finished = false;
  const wait = pause.wait(controller.signal).then(() => {
    finished = true;
  });
  await Promise.resolve();
  expect(states.at(-1)).toBe("paused");
  expect(finished).toBe(false);
  await pause.resume();
  await wait;
  await pause.request();
  const cancelled = pause.wait(controller.signal);
  const assertion = expect(cancelled).rejects.toMatchObject({
    name: "AbortError",
  });
  controller.abort();
  await assertion;
});


it("does not lose a resume arriving while the paused event is being persisted", async () => {
  let stored!: () => void;
  const storage = new Promise<void>((resolve) => {
    stored = resolve;
  });
  const pause = new RunPause(async (state) => {
    if (state === "paused") await storage;
  });
  await pause.request();
  const wait = pause.wait(new AbortController().signal);
  await pause.resume();
  stored();
  await wait;
});

it("keeps a rejected approval group rejected after pause and resume", async () => {
  let notify!: () => void;
  const paused = new Promise<void>((resolve) => {
    notify = resolve;
  });
  const pause = new RunPause(async (state) => {
    if (state === "paused") notify();
  });
  const registry = new ToolRegistry();
  let approvals = 0,
    effects = 0,
    rounds = 0;
  registry.register("test", {
    definition: {
      id: "write",
      title: "write",
      description: "",
      inputSchema: {},
      requiredPermissions: [],
      approvalGroup: "writes",
    },
    async execute() {
      effects++;
      return "written";
    },
  });
  const loop = new AgentLoop({
    waitForResume: (signal) => pause.wait(signal),
    executor: new ToolExecutor(registry, async () => {
      approvals++;
      await pause.request();
      return false;
    }),
    model: {
      async *stream(request) {
        if (rounds++ === 0) {
          yield {
            type: "tool-call",
            id: "first",
            name: "write",
            input: { value: 1 },
          };
          yield {
            type: "tool-call",
            id: "second",
            name: "write",
            input: { value: 2 },
          };
        } else
          for (const message of request.messages.filter(
            (message) => message.role === "tool",
          ))
            expect(JSON.parse(message.content).error).toBe("PERMISSION_DENIED");
        yield { type: "completed" };
      },
    },
  });
  const run = (async () => {
    for await (const _ of loop.run({
      sessionId: "s" as SessionId,
      runId: "r" as RunId,
      tools: [],
      messages: [],
      signal: new AbortController().signal,
    })) {
    }
  })();
  await paused;
  await pause.resume();
  await run;
  expect(approvals).toBe(1);
  expect(effects).toBe(0);
});

it("pauses between tool batches and resumes the same call group without repeating writes", async () => {
  let signalPaused!: () => void;
  const paused = new Promise<void>((resolve) => {
    signalPaused = resolve;
  });
  const pause = new RunPause(async (state) => {
    if (state === "paused") signalPaused();
  });
  const effects: number[] = [];
  const registry = new ToolRegistry();
  registry.register("test", {
    definition: {
      id: "write",
      title: "write",
      description: "",
      inputSchema: {},
      requiredPermissions: [],
    },
    async execute(input) {
      effects.push((input as { index: number }).index);
      if (effects.length === 1) await pause.request();
      return "saved";
    },
  });
  let rounds = 0;
  const loop = new AgentLoop({
    waitForResume: (signal) => pause.wait(signal),
    executor: new ToolExecutor(registry, async () => true),
    model: {
      async *stream(request) {
        if (rounds++ === 0) {
          yield {
            type: "tool-call",
            id: "first",
            name: "write",
            input: { index: 1 },
          };
          yield {
            type: "tool-call",
            id: "second",
            name: "write",
            input: { index: 2 },
          };
        } else
          expect(
            request.messages
              .filter((message) => message.role === "tool")
              .map((message) => message.toolCallId),
          ).toEqual(["first", "second"]);
        yield { type: "completed" };
      },
    },
  });
  const run = (async () => {
    for await (const _ of loop.run({
      sessionId: "s" as SessionId,
      runId: "r" as RunId,
      tools: [],
      messages: [],
      signal: new AbortController().signal,
    })) {
    }
  })();
  await paused;
  expect(effects).toEqual([1]);
  expect(rounds).toBe(1);
  await pause.resume();
  await run;
  expect(effects).toEqual([1, 2]);
  expect(rounds).toBe(2);
});
