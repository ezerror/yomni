import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { diagnosticError } from "@yomni/contracts";
import { startCodexTerminalServer } from "../src/adapters/codex-terminal-server";
import { StdioRpc } from "../src/transport/stdio-rpc";
import { spawn, type ChildProcess } from "node:child_process";
import { installRemoteWorkspaceTransport } from "@yomni/plugin-sdk/workspace-transport";
import { AcpStdioRpc } from "../src/transport/acp-stdio-rpc";
import { ClaudeChannel } from "../src/protocols/claude-channel";

const entry = resolve("tests/fixtures/codex-transport.cjs");
const unicode = "C:/项目/rené/📚/记录.jsonl";
it.each(["codex", "claude", "acp"])(
  "keeps %s responsive under remote stderr pressure",
  async (protocol) => {
    const cwd = "ssh://test/work";
    let child: ChildProcess | undefined;
    const dispose = installRemoteWorkspaceTransport({
      file: async () => {
        throw new Error("unexpected file access");
      },
      pty: async () => {
        throw new Error("unexpected pty");
      },
      spawn(command, args, options) {
        expect(command).toBe("sh");
        expect(options.cwd).toBe(cwd);
        expect(args).toContain(protocol);
        return (child = spawn(process.execPath, [entry], {
          env: { ...process.env, MODE: "remote" },
          stdio: "pipe",
          windowsHide: true,
        }));
      },
    });
    try {
      const client =
        protocol === "codex"
          ? new StdioRpc(protocol, [], false, { cwd })
          : protocol === "acp"
            ? new AcpStdioRpc(protocol, [], cwd)
            : new ClaudeChannel(protocol, [], cwd);
      const exited = new Promise<void>((resolve) =>
        child!.once("close", () => resolve()),
      );
      try {
        const timeout = AbortSignal.timeout(1100);
        const fail = new Promise<never>((_, reject) =>
          timeout.addEventListener(
            "abort",
            () => reject(new Error("no protocol reply under stderr pressure")),
            { once: true },
          ),
        );
        expect(
          await Promise.race([client.request("initialize", {}), fail]),
        ).toEqual({ value: unicode });
      } finally {
        client.close();
        child!.stderr?.resume();
        await exited;
      }
    } finally {
      dispose();
    }
  },
);
async function fixture(mode: string) {
  const cwd = await mkdtemp(join(tmpdir(), "codex-transport-"));
  const env = { ...process.env, MODE: mode, MARK: join(cwd, "ready") };
  const controller = new AbortController();
  const start = () =>
    startCodexTerminalServer(entry, cwd, env, controller.signal, "on-request");
  async function pid() {
    return vi.waitFor(
      async () => {
        const id = Number(await readFile(env.MARK, "utf8"));
        if (!(id > 0)) throw new Error("marker not ready");
        return id;
      },
      { timeout: 2000, interval: 20 },
    );
  }
  return { cwd, env, controller, start, pid };
}
async function counters(mark: string) {
  return JSON.parse(await readFile(mark + ".json", "utf8"));
}

it("reconnects to the same terminal after two pre-open resets, then initializes exactly once", async () => {
  const fx = await fixture("reset-twice");
  const server = await fx.start();
  try {
    expect(await server.request("echo", {})).toBe(unicode);
    expect(await counters(fx.env.MARK)).toEqual({ connections: 3, initialize: 1 });
  } finally {
    await server.close();
  }
  const pid = await fx.pid();
  expect(() => process.kill(pid, 0)).toThrow();
});

it.each([
  ["reset", 3, 0, "TERMINAL_CONNECT", "ECONNRESET"],
  ["rejected", 1, 0, "TERMINAL_CONNECT", "403"],
  ["init-closed", 1, 1, "TERMINAL_INITIALIZE", "CLOSED"],
  ["exit-before-listen", 0, 0, "TERMINAL_LISTEN", "CLOSED"],
] as const)("reports %s at the right terminal stage and reaps the process", async (mode, connections, initialize, code, detail) => {
  const fx = await fixture(mode);
  const cause = await fx.start().then(async (server) => {
    await server.close();
    throw new Error("Expected startup failure");
  }, error => error);
  const event = diagnosticError(cause);
  expect(event.code).toBe(code);
  if (detail === "403") expect(event.status).toBe(403);
  else expect(event.causes).toContain(detail);
  expect(JSON.stringify(event)).not.toMatch(/PRIVATE|Bearer|127\.0\.0\.1|workspace|[a-f0-9]{64}/);
  if (connections) expect(await counters(fx.env.MARK)).toEqual({ connections, initialize });
  const pid = await fx.pid();
  expect(() => process.kill(pid, 0)).toThrow();
});

it("cancels an unfinished terminal handshake without reconnecting", async () => {
  const fx = await fixture("blocked");
  const result = fx.start().catch(e => e);
  const pid = await fx.pid();
  await vi.waitFor(async () => expect((await counters(fx.env.MARK)).connections).toBe(1));
  const abort = new Error("left before connection");
  fx.controller.abort(abort);
  expect(await result).toBe(abort);
  expect(await counters(fx.env.MARK)).toEqual({ connections: 1, initialize: 0 });
  expect(() => process.kill(pid, 0)).toThrow();
});

it("keeps string and numeric terminal requests separate from a same-ID reply", async () => {
  const fx = await fixture("interleaved");
  const server = await fx.start();
  const events: unknown[] = [];
  const unsubscribe = server.subscribe(message => events.push(message));
  try {
    expect(await server.request("interleave", {})).toBe(unicode);
    expect(events).toEqual([
      { id: 2, method: "approval" },
      { id: "2", method: "approval" },
      { method: "turn/completed" },
    ]);
    expect(await server.request("echo", {})).toBe(unicode);
  } finally {
    unsubscribe();
    await server.close();
  }
});
it.each(["endpoint-stderr", "endpoint-stdout"])(
  "drains diagnostics after discovering the private terminal on %s",
  async (mode) => {
    const fx = await fixture(mode);
    const server = await fx.start();
    try {
      expect(await server.request("echo", {})).toBe(unicode);
    } finally {
      await server.close();
    }
    const pid = await fx.pid();
    expect(() => process.kill(pid, 0)).toThrow();
  },
);
it.each(["stalled", "silent"])(
  "cancels a %s terminal during startup and waits for process exit",
  async (mode) => {
    const fx = await fixture(mode);
    const outcome = fx.start().then(
      async (server) => {
        await server.close();
        return null;
      },
      (error) => error,
    );
    const pid = await fx.pid();
    const stopped = new Error("cancelled during initialize");
    fx.controller.abort(stopped);
    expect(await outcome).toBe(stopped);
    expect(() => process.kill(pid, 0)).toThrow();
  },
);
const executable = process.env.YOMNI_TEST_CODEX_BINARY;
it.runIf(executable)(
  "opens and closes a real private terminal server without a user profile or model call",
  async () => {
    const cwd = await mkdtemp(join(tmpdir(), "codex-terminal-"));
    const env = {
      SystemRoot: process.env.SystemRoot,
      PATH: process.env.PATH,
      TEMP: cwd,
      TMP: cwd,
      HOME: cwd,
      USERPROFILE: cwd,
      CODEX_HOME: cwd,
      OPENAI_BASE_URL: "http://127.0.0.1:1/v1",
    };
    const startup = new AbortController();
    const server = await startCodexTerminalServer(
      executable!,
      cwd,
      env,
      startup.signal,
      "on-request",
    );
    try {
      startup.abort();
      expect(await server.request("thread/loaded/list", {})).toMatchObject({
        data: [],
      });
      // An ephemeral empty thread does not submit a turn or call a model.
      const { thread } = await server.request<{ thread: { id: string } }>("thread/start", {
        cwd, ephemeral: true, model: "gpt-5.4",
      });
      expect(thread.id).toBeTruthy();
      const list = await server.request("thread/backgroundTerminals/list", { threadId: thread.id });
      expect(list).toMatchObject({ data: [] });
    } finally {
      await server.close();
    }
  },
  20000,
);
it("reads split Unicode in a private App Server's stdout, then cleans up after timeout", async () => {
  const fx = await fixture("pipe");
  const rpc = new StdioRpc(entry, [], false, { cwd: fx.cwd, env: fx.env });
  try {
    expect(await rpc.request("echo")).toBe(unicode);
    await expect(rpc.request("hang", {}, 250)).rejects.toThrow(/timed out/);
  } finally {
    rpc.close();
    await rpc.waitForExit();
  }
  const pid = await fx.pid();
  expect(() => process.kill(pid, 0)).toThrow();
});
