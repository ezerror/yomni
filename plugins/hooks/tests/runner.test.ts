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

it.each([
  ["win32", "ssh://linux/home/user/project", "/bin/sh", ["-c", rule.command]],
  [
    "win32",
    "C:/workspace",
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", rule.command],
  ],
  ["linux", "/home/user/project", "/bin/sh", ["-c", rule.command]],
  ["darwin", "ssh://linux/home/user/project", "/bin/sh", ["-c", rule.command]],
])(
  "selects the workspace shell on %s for %s",
  async (platform, workspacePath, executable, args) => {
    const original = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", {
      ...original,
      value: platform,
    });
    try {
      const execute = vi.fn(async (id: string) => {
        if (id === "pal.process.start") return { processId: "remote-process" };
        if (id === "pal.process.read")
          return {
            status: "exited",
            nextCursor: 0,
            hasMore: false,
            lostOutput: false,
            chunks: [],
            exit: { code: 0 },
          };
        return {};
      });
      const host = { command: () => ({ execute }) } as unknown as PluginContext;
      const result = await runHookCommand(
        host,
        rule,
        {
          projectId: "project",
          sessionId: "session",
          workspacePath: workspacePath as string,
          signal: new AbortController().signal,
        },
        { event: "beforePrompt" },
      );
      expect(execute).toHaveBeenCalledWith(
        "pal.process.start",
        expect.objectContaining({
          executable,
          args,
          cwd: workspacePath,
          mode: "pipe",
          stdin: true,
          lifetime: "request",
          scope: "session",
        }),
      );
      expect(result).toEqual({
        code: 0,
        stdout: "",
        stderr: "",
        timedOut: false,
      });
      expect(execute).toHaveBeenCalledWith("pal.process.close-stdin", {
        processId: "remote-process",
      });
      expect(execute).toHaveBeenCalledWith("pal.process.stop", {
        processId: "remote-process",
      });
    } finally {
      Object.defineProperty(process, "platform", original);
    }
  },
);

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
