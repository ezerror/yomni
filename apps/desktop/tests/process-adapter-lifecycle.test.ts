import { execFileSync, type ChildProcess } from "node:child_process";
import type { IPty } from "node-pty";
import { afterEach, expect, it, vi } from "vitest";
import {
  startNativeProcess,
  startProcess,
  type ProcessHandle,
} from "../src/main/processes/process-adapter";
import { ptyWorker } from "./fixtures/pty-worker";
const worker = ptyWorker();

// Observe the real native endpoints. Counting all handles in the Vitest worker
// is noisy (IPC and unrelated tests also own pipes).
type Native = IPty & {
  _agent: {
    inSocket: import("node:net").Socket;
    _conoutSocketWorker: { _worker: import("node:worker_threads").Worker };
    _$onProcessExit: (code: number) => void;
  };
};
const capture = vi.hoisted(() => ({
  spawned: [] as Native[],
  delayExit: 0,
  workers: [] as ChildProcess[],
}));
vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:child_process")>();
  return {
    ...real,
    spawn(...args: Parameters<typeof real.spawn>) {
      const child = real.spawn(...args);
      if (args[1]?.[0]?.endsWith("pty-host.worker.cjs"))
        capture.workers.push(child);
      return child;
    },
  };
});
vi.mock("node-pty", async (importOriginal) => {
  const real = await importOriginal<typeof import("node-pty")>();
  return {
    spawn: (...args: Parameters<typeof real.spawn>) => {
      const raw = real.spawn(...args) as Native;
      capture.spawned.push(raw);
      if (capture.delayExit) {
        // ConPTY reports shell exit and output EOF on independent threads.
        // Force the ordering that otherwise only occurs under concurrent load.
        const agent = raw._agent;
        const nativeExit = agent._$onProcessExit.bind(agent);
        agent._$onProcessExit = (code) =>
          setTimeout(() => nativeExit(code), capture.delayExit);
      }
      return raw;
    },
  };
});

const windows = it.runIf(process.platform === "win32");
const live = new Set<ProcessHandle>();
afterEach(() => {
  for (const handle of live) handle.stop();
  live.clear();
  capture.spawned.length = 0;
  capture.workers.length = 0;
  capture.delayExit = 0;
});

function consoleNode() {
  return execFileSync("where.exe", ["node.exe"], {
    encoding: "utf8",
    windowsHide: true,
  }).split(/\r?\n/)[0]!;
}

async function launch(executable: string, script: string, direct = false) {
  const output: string[] = [];
  const exits: (number | null)[] = [];
  const signals: (string | undefined)[] = [];
  let done!: () => void;
  const closed = new Promise<void>((resolve) => {
    done = resolve;
  });
  const handle = await (direct ? startNativeProcess : startProcess)(
    {
      mode: "pty",
      executable,
      args: ["-e", script],
      cwd: process.cwd(),
      env: { ELECTRON_RUN_AS_NODE: "1" },
    },
    {
      output: (_, chunk) => output.push(chunk),
      exit: (code, signal) => {
        exits.push(code);
        signals.push(signal);
        done();
      },
    },
    worker(),
  );
  live.add(handle);
  void closed.then(() => live.delete(handle));
  return { handle, closed, exits, output, signals };
}

windows(
  "answers only the startup DA1 without a renderer and preserves the last output",
  async () => {
    const session = await launch(
      consoleNode(),
      'process.stdout.write("READY中文\\x1b[cEND\\n"); process.exitCode = 17;',
    );
    await session.closed;
    expect(session.exits).toEqual([17]);
    const transcript = session.output.join("");
    expect(transcript).toContain("READY中文");
    expect(transcript).toContain("END");
    expect(transcript.slice(0, transcript.indexOf("READY"))).not.toContain(
      "\x1b[c",
    );
  },
  12_000,
);

windows(
  "keeps a real nonzero shell exit when the output pipe closes before the native callback",
  async () => {
    capture.delayExit = 180;
    const session = await launch(
      process.execPath,
      "process.exitCode = 31;",
      true,
    );
    await session.closed;
    expect(session.exits).toEqual([31]);
  },
  12_000,
);

windows(
  "keeps input and the last resize made before the console's first output",
  async () => {
    const session = await launch(
      consoleNode(),
      [
        "process.stdin.once('data', input => {",
        "process.stdin.pause();",
        "setTimeout(() => console.log('ANSWER:' + input.toString().trim() + '/' + process.stdout.columns), 100);",
        "});",
      ].join(""),
    );
    session.handle.resize(105, 30);
    session.handle.resize(121, 32);
    session.handle.write("ping\r");
    await session.closed;
    expect(session.exits).toEqual([0]);
    expect(session.output.join("")).toContain("ANSWER:ping/121");
  },
  10_000,
);

windows(
  "releases the input pipe and relay after a natural native exit",
  async () => {
    const session = await launch(consoleNode(), 'console.log("done")', true);
    await session.closed;
    const { _agent } = capture.spawned[0]!;
    await vi.waitFor(
      () => {
        expect(_agent.inSocket.destroyed).toBe(true);
        expect(_agent._conoutSocketWorker._worker.threadId).toBe(-1);
      },
      { timeout: 4000 },
    );
  },
  10_000,
);

windows(
  "releases every isolated PTY host after concurrent silent and noisy exits",
  async () => {
    const node = consoleNode();
    const sessions = await Promise.all(
      [0, 7, 17, 31, 5, 6].map((code, index) =>
        launch(
          index % 2 ? process.execPath : node,
          "process.exitCode = " + code,
        ),
      ),
    );
    await Promise.all(sessions.map(({ closed }) => closed));
    expect(sessions.map(({ exits }) => exits)).toEqual([
      [0],
      [7],
      [17],
      [31],
      [5],
      [6],
    ]);
    expect(new Set(capture.workers.map((child) => child.pid)).size).toBe(6);
    await vi.waitFor(
      () => {
        for (const child of capture.workers) expect(child.exitCode).toBe(0);
      },
      { timeout: 4000 },
    );
  },
  15_000,
);

windows(
  "stops a paused process tree, keeps its sibling usable, and releases the relay",
  async () => {
    const node = consoleNode();
    const owner = await launch(
      node,
      [
        "const sub = require('node:child_process').spawn(process.execPath,",
        "['-e','setInterval(()=>{},1000)'], {stdio:'ignore'});",
        "console.log('CHILD=' + sub.pid);",
        "setInterval(()=>{},1000);",
      ].join(""),
    );
    const sibling = await launch(
      node,
      [
        "console.log('SIBLING');",
        "process.stdin.once('data', data => {console.log('OK-' + data); process.exitCode=23; process.stdin.pause()});",
      ].join(""),
    );
    await vi.waitFor(
      () => {
        expect(owner.output.join("")).toMatch(/CHILD=\d+/);
        expect(sibling.output.join("")).toContain("SIBLING");
      },
      { timeout: 7500 },
    );
    const childPid = Number(/CHILD=(\d+)/.exec(owner.output.join(""))![1]);
    expect(process.kill(childPid, 0)).toBe(true);
    owner.handle.setOutputPaused!(true);
    owner.handle.stop();
    owner.handle.stop();
    await owner.closed;
    expect(owner.exits).toHaveLength(1);
    await vi.waitFor(() => {
      for (const pid of [owner.handle.pid!, childPid]) {
        expect(() => process.kill(pid, 0)).toThrow();
      }
    });
    expect(process.kill(sibling.handle.pid!, 0)).toBe(true);
    sibling.handle.write("test\r");
    await sibling.closed;
    expect(sibling.output.join("")).toContain("OK-test");
    expect(sibling.exits).toEqual([23]);
    await vi.waitFor(() => expect(capture.workers[0]!.exitCode).toBe(0), {
      timeout: 3500,
    });
  },
  20_000,
);

windows(
  "contains a crashed native host and still accepts input on the neighboring PTY",
  async () => {
    const node = consoleNode();
    const first = await launch(
      node,
      "setTimeout(()=>{},8000); console.log('FIRST');",
    );
    const second = await launch(
      node,
      [
        "console.log('SECOND');",
        "process.stdin.once('data', data => {console.log('OK-' + data); process.stdin.pause()});",
      ].join(""),
    );
    await vi.waitFor(
      () => {
        expect(first.output.join("")).toContain("FIRST");
        expect(second.output.join("")).toContain("SECOND");
      },
      { timeout: 4000 },
    );
    expect(capture.workers[0]!.kill()).toBe(true);
    await first.closed;
    expect(first.exits).toEqual([null]);
    expect(first.signals).toEqual(["worker-exit"]);
    second.handle.write("after-crash\r");
    await second.closed;
    expect(second.output.join("")).toContain("OK-after-crash");
    expect(second.exits).toEqual([0]);
    await vi.waitFor(
      () => {
        expect(() => process.kill(first.handle.pid!, 0)).toThrow();
      },
      { timeout: 2500 },
    );
  },
  12_000,
);

windows(
  "rejects an unavailable executable and reaps its worker without a synthetic exit",
  async () => {
    const exit = vi.fn();
    await expect(
      startProcess(
        {
          mode: "pty",
          executable: "yomni-no-such-console-ever.exe",
          cwd: process.cwd(),
        },
        { output() {}, exit },
        worker(),
      ),
    ).rejects.toThrow(/file|executable|not found|create process/i);
    await vi.waitFor(() => expect(capture.workers[0]!.exitCode).toBe(0));
    expect(exit).not.toHaveBeenCalled();
  },
  8000,
);

windows(
  "drains high-volume Unicode output in order through worker backpressure",
  async () => {
    const session = await launch(
      consoleNode(),
      [
        "const lines=Array.from({length: 4096}, (_,i) => 'ROW-'+i+'-中文-END');",
        "process.stdout.write(lines.join('\\n')+'\\nLAST\\n'); process.exitCode=9;",
      ].join(""),
    );
    await session.closed;
    expect(session.exits).toEqual([9]);
    const data = session.output.join("");
    const rows = [...data.matchAll(/ROW-(\d+)-中文-END/g)].map((match) =>
      Number(match[1]),
    );
    expect(rows).toHaveLength(4096);
    expect(rows).toEqual(Array.from({ length: 4096 }, (_, i) => i));
    expect(data).toContain("LAST");
  },
  15_000,
);

windows(
  "a disconnected desktop releases its ordinary terminal even without a stop message",
  async () => {
    const session = await launch(
      consoleNode(),
      "setTimeout(()=>{},10000); console.log('ACTIVE');",
    );
    await vi.waitFor(
      () => expect(session.output.join("")).toContain("ACTIVE"),
      { timeout: 4000 },
    );
    const worker = capture.workers[0]!;
    worker.stdin!.end();
    await vi.waitFor(
      () => {
        expect(worker.exitCode).toBe(0);
        expect(() => process.kill(session.handle.pid!, 0)).toThrow();
      },
      { timeout: 5000 },
    );
    await session.closed;
    expect(session.exits).toHaveLength(1);
  },
  12_000,
);
