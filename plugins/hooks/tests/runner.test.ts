import { expect, it, vi } from "vitest";
import type { PluginContext } from "@yomni/plugin-sdk";
import type { ProcessReadResult } from "@yomni/plugin-sdk/desktop";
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
        if (id === "yomni.process.start") return { processId: "remote-process" };
        if (id === "yomni.process.read")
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
        "yomni.process.start",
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
      expect(execute).toHaveBeenCalledWith("yomni.process.send-input", {
        processId: "remote-process",
        data: JSON.stringify({ event: "beforePrompt" }) + "\n",
      });
      expect(execute).toHaveBeenCalledWith("yomni.process.stop", {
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
      if (id === "yomni.process.start") return { processId: "process" };
      if (id === "yomni.process.read")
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
    "yomni.process.start",
    "yomni.process.send-input",
    "yomni.process.read",
    "yomni.process.stop",
  ]);
  expect(execute.mock.calls[1]?.[1]).toMatchObject({
    processId: "process",
    data: '{"event":"beforePrompt"}\n',
  });
});

it("submits a large multilingual event once and serializes it once", async () => {
  const content = "x".repeat(65515) + "🌏中文".repeat(200000);
  const toJSON = vi.fn(() => ({ event: "beforePrompt", content }));
  const execute = vi.fn(async (id: string, _input: unknown) => {
    if (id === "yomni.process.start") return { processId: "process" };
    if (id === "yomni.process.read")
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
  const result = await runHookCommand(
    { command: () => ({ execute }) } as unknown as PluginContext,
    rule,
    {
      projectId: "p",
      sessionId: "s",
      runId: "r",
      workspacePath: "C:/workspace",
      signal: new AbortController().signal,
    },
    { toJSON },
  );
  expect(result.code).toBe(0);
  expect(toJSON).toHaveBeenCalledOnce();
  const inputs = execute.mock.calls.filter(
    ([id]) => id === "yomni.process.send-input",
  );
  expect(inputs).toHaveLength(1);
  expect(JSON.parse((inputs[0]![1] as { data: string }).data).content).toBe(
    content,
  );
  expect(
    execute.mock.calls.some(
      ([id]) => id === "yomni.process.write" || id === "yomni.process.close-stdin",
    ),
  ).toBe(false);
});

it("keeps the output cursor while a refused input is followed by a delayed exit", async () => {
  const reads = [
    {
      status: "running",
      nextCursor: 5,
      chunks: [{ stream: "stdout", data: "note\n" }],
      hasMore: false,
      lostOutput: false,
    },
    {
      status: "exited",
      nextCursor: 12,
      chunks: [{ stream: "stderr", data: "denied\n" }],
      hasMore: false,
      lostOutput: false,
      exit: { code: 2 },
    },
  ];
  const execute = vi.fn(
    async (id: string, _input: unknown): Promise<unknown> => {
      if (id === "yomni.process.start") return { processId: "process" };
      if (id === "yomni.process.send-input") return { accepted: false };
      if (id === "yomni.process.read") return reads.shift();
      return {};
    },
  );
  const result = await runHookCommand(
    { command: () => ({ execute }) } as unknown as PluginContext,
    rule,
    {
      projectId: "p",
      sessionId: "s",
      runId: "r",
      workspacePath: "C:/workspace",
      signal: new AbortController().signal,
    },
    {},
  );
  expect(result).toMatchObject({
    code: 2,
    stdout: "note\n",
    stderr: "denied\n",
    timedOut: false,
  });
  expect(
    execute.mock.calls
      .filter(([id]) => id === "yomni.process.read")
      .map(([, input]) => (input as { cursor: number }).cursor),
  ).toEqual([0, 5]);
});

it("does not suppress unrelated input-command failures", async () => {
  const execute = vi.fn(
    async (id: string, _input: unknown): Promise<unknown> => {
      if (id === "yomni.process.start") return { processId: "process" };
      if (id === "yomni.process.send-input") throw new Error("Permission denied");
      return {};
    },
  );
  await expect(
    runHookCommand(
      { command: () => ({ execute }) } as unknown as PluginContext,
      rule,
      {
        projectId: "p",
        sessionId: "s",
        runId: "r",
        workspacePath: "C:/workspace",
        signal: new AbortController().signal,
      },
      {},
    ),
  ).rejects.toThrow("Permission denied");
  expect(execute.mock.calls.some(([id]) => id === "yomni.process.read")).toBe(
    false,
  );
  expect(execute.mock.calls.at(-1)?.[0]).toBe("yomni.process.stop");
});

it("honors cancellation while waiting for exit after a refused input delivery", async () => {
  const controller = new AbortController();
  let waiting!: () => void;
  const reading = new Promise<void>((resolve) => {
    waiting = resolve;
  });
  let reads = 0;
  const execute = vi.fn(
    async (id: string, _input: unknown): Promise<unknown> => {
      if (id === "yomni.process.start") return { processId: "process" };
      if (id === "yomni.process.send-input") return { accepted: false };
      if (id === "yomni.process.read") {
        if (++reads === 1)
          return {
            status: "running",
            nextCursor: 5,
            chunks: [{ stream: "stdout", data: "note\n" }],
            lostOutput: false,
            hasMore: false,
          };
        return new Promise((_resolve, reject) => {
          controller.signal.addEventListener(
            "abort",
            () => reject(controller.signal.reason),
            { once: true },
          );
          waiting();
        });
      }
      return {};
    },
  );
  const result = runHookCommand(
    { command: () => ({ execute }) } as unknown as PluginContext,
    rule,
    {
      projectId: "p",
      sessionId: "s",
      runId: "r",
      workspacePath: "C:/workspace",
      signal: controller.signal,
    },
    {},
  ).then(
    () => undefined,
    (error) => error,
  );
  await reading;
  controller.abort(new Error("Hook cancelled"));
  expect(await result).toMatchObject({ message: "Hook cancelled" });
  expect((execute.mock.calls.at(-1)?.[1] as { cursor: number }).cursor).toBe(5);
});
