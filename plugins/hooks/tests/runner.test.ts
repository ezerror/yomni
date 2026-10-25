import { expect, it, vi } from "vitest";
import type { PluginContext, ProcessReadResult } from "@anypal/plugin-sdk";
import { runHookCommand } from "../src/runner";
import type { HookRule } from "../src/store";

const rule: HookRule = {
  id: "check",
  name: "Check",
  event: "beforePrompt",
  command: "exit 2",
  enabled: true,
  timeoutMs: 1000,
};

it("sends one JSON event, closes stdin and reads the command result", async () => {
  const execute = vi.fn(
    async (id: string, _input: unknown): Promise<unknown> => {
      if (id === "pal.process.start") return { processId: "process" };
      if (id === "pal.process.read")
        return {
          processId: "process",
          status: "exited",
          nextCursor: 6,
          hasMore: false,
          lostOutput: false,
          chunks: [{ stream: "stderr", data: "denied" }],
          exit: { code: 2 },
        } satisfies Partial<ProcessReadResult>;
      return {};
    },
  );
  const host = { command: () => ({ execute }) } as unknown as PluginContext;
  const result = await runHookCommand(
    host,
    rule,
    {
      projectId: "project",
      sessionId: "session",
      runId: "run",
      workspacePath: "C:/workspace",
      signal: new AbortController().signal,
    },
    { event: "beforePrompt" },
  );
  expect(result).toMatchObject({ code: 2, stderr: "denied", timedOut: false });
  expect(execute.mock.calls.map(([id]) => id)).toEqual([
    "pal.process.start",
    "pal.process.write",
    "pal.process.close-stdin",
    "pal.process.read",
    "pal.process.stop",
  ]);
  expect(execute.mock.calls[1]?.[1]).toMatchObject({
    processId: "process",
    data: '{"event":"beforePrompt"}\n',
  });
});
