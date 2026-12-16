import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { vi } from "vitest";
import {
  startProcess,
  type ProcessHandle,
  type ProcessEvents,
} from "../src/main/processes/process-adapter";
import { reconnectPty } from "../src/main/processes/pty-host";
import { PtyReplay } from "../src/main/processes/pty-replay";
import { ptyWorker } from "./fixtures/pty-worker";

const worker = ptyWorker();
const live = new Set<ProcessHandle>();
const windows = it.runIf(process.platform === "win32");
afterEach(() => {
  for (const handle of live) handle.stop();
  live.clear();
});

function identity() {
  return {
    id: randomBytes(16).toString("hex"),
    secret: randomBytes(32).toString("hex"),
  };
}

function observe() {
  const chunks: string[] = [];
  const exit = vi.fn();
  const events: ProcessEvents = {
    exit,
    output: (_, data) => chunks.push(data),
  };
  return { text: () => chunks.join(""), events, exit };
}

async function session() {
  const view = observe();
  const executable = execFileSync("where.exe", ["node.exe"], {
    encoding: "utf8",
    windowsHide: true,
  }).split(/\r?\n/)[0]!;
  const original = await startProcess(
    {
      mode: "pty",
      executable,
      cwd: process.cwd(),
      terminalKey: "pane",
      args: [
        "-e",
        [
          "let state=0; const timeout=setTimeout(()=>process.exit(42),30000);",
          "console.log('SHELL-'+process.pid);",
          "process.stdin.on('data', value => {",
          "const cmd = value.toString().trim();",
          "if (cmd === 'bye') { process.stdin.pause(); clearTimeout(timeout); process.exitCode=17; }",
          "else if (cmd === 'later') setTimeout(()=>console.log('OFFLINE-中文-'+state),350);",
          "else if (cmd === 'burst') setTimeout(()=>{ process.stdout.write('abcdefgh🐾'.repeat(114000));console.log('\\r\\nDONE-输出'); },50);",
          "else console.log('COUNT-'+(++state)+'-'+cmd);",
          "});",
        ].join(""),
      ],
    },
    view.events,
    worker(),
  );
  live.add(original);
  await vi.waitFor(
    () => expect(view.text()).toContain("SHELL-" + original.pid),
    { timeout: 4000 },
  );
  return { original, view };
}

it("keeps a bounded memory tail with absolute UTF-16 cursors and intact emoji", () => {
  const history = new PtyReplay(4);
  history.append("A✨🐾");
  history.append("中文!");
  const chunks: string[] = [];
  history.drainTo((chunk) => chunks.push(chunk));
  expect(chunks.join("")).toBe("中文!");
  expect(history.base).toBe(4);
});

windows(
  "reattaches the original shell with its size, memory and output written while paused and offline",
  async () => {
    const { original, view } = await session();
    const ticket = identity();
    await original.setRetention!(ticket);
    original.resize(119, 37);
    original.write("first\r");
    await vi.waitFor(() => expect(view.text()).toContain("COUNT-1-first"));
    original.setOutputPaused!(true);
    original.write("later\r");
    original.detach!();
    await new Promise((resolve) => setTimeout(resolve, 600));
    const restored = observe();
    const next = await reconnectPty(ticket, restored.events);
    live.add(next);
    expect(next.pid).toBe(original.pid);
    expect(next.initialSize).toEqual({ cols: 119, rows: 37 });
    expect(next.frame).toMatchObject({
      cols: 119,
      rows: 37,
      cursor: restored.text().length,
    });
    expect(next.frame?.data).toContain("OFFLINE-中文-1");
    next.write("second\r");
    await vi.waitFor(() => expect(restored.text()).toContain("COUNT-2-second"));
    expect(restored.text()).toContain("OFFLINE-中文-1");
    expect(restored.text().match(/COUNT-1-first/g)).toHaveLength(1);
    expect(view.exit).not.toHaveBeenCalled();
    expect(view.text()).not.toContain("OFFLINE");
    next.write("bye\r");
    await vi.waitFor(
      () =>
        expect(restored.exit).toHaveBeenCalledExactlyOnceWith(17, undefined),
      { timeout: 3000 },
    );
    await expect(reconnectPty(ticket, observe().events)).rejects.toThrow();
  },
  12_000,
);

windows(
  "carries a user's clear through detach without losing intervening output or cursor offsets",
  async () => {
    const { original, view } = await session();
    const ticket = identity();
    await original.setRetention!(ticket);
    original.write("old-line\r");
    await vi.waitFor(() => expect(view.text()).toContain("COUNT-1-old-line"));
    const marker = view.text().length;
    original.write("new-line\r");
    await vi.waitFor(() => expect(view.text()).toContain("COUNT-2-new-line"));
    original.clearScrollback!(marker);
    original.detach!();
    const restored = observe();
    const from = vi.fn();
    const current = await reconnectPty(ticket, {
      ...restored.events,
      replayFrom: from,
    });
    live.add(current);
    expect(from).toHaveBeenCalledExactlyOnceWith(marker);
    expect(restored.text()).not.toContain("old-line");
    expect(restored.text()).toContain("COUNT-2-new-line");
    expect(current.frame?.data).not.toContain("old-line");
    expect(current.frame?.data).toContain("COUNT-2-new-line");
    expect(current.frame?.cursor).toBe(marker + restored.text().length);
    current.write("next\r");
    await vi.waitFor(() => expect(restored.text()).toContain("COUNT-3-next"));
  },
  12_000,
);

windows(
  "bounds a large burst across detach, replay and a second reconnect, with a live input tail",
  async () => {
    const { original } = await session();
    const ticket = identity();
    await original.setRetention!(ticket);
    original.write("burst\r");
    original.detach!();
    await new Promise((resolve) => setTimeout(resolve, 150));
    const first = observe();
    const attached = await reconnectPty(ticket, first.events);
    live.add(attached);
    await vi.waitFor(
      () => expect(first.text().includes("DONE-输出")).toBe(true),
      { timeout: 15000 },
    );
    attached.detach!();
    const last = observe();
    let marker = 0;
    const shell = await reconnectPty(ticket, {
      ...last.events,
      replayFrom: (offset) => {
        marker = offset;
      },
    });
    live.add(shell);
    const text = last.text();
    expect(marker).toBeGreaterThan(0);
    expect(text.length).toBeLessThanOrEqual(1_000_000);
    expect(text.startsWith("\uFFFD") || /^[\udc00-\udfff]/.test(text)).toBe(
      false,
    );
    expect(text.match(/DONE-输出/g)).toHaveLength(1);
    expect(shell.frame?.cursor).toBe(marker + text.length);
    expect(shell.frame?.data.includes("DONE-输出")).toBe(true);
    shell.write("after-burst\r");
    await vi.waitFor(
      () => expect(last.text().includes("COUNT-1-after-burst")).toBe(true),
      { timeout: 3000 },
    );
  },
  25_000,
);

windows(
  "rejects a concurrent or mismatched owner and supports a second detach, opt-out and close",
  async () => {
    const { original, view } = await session();
    const ticket = identity();
    await original.setRetention!(ticket);
    await expect(reconnectPty(ticket, observe().events)).rejects.toMatchObject({
      code: "EBUSY",
    });
    const stranger = observe();
    await expect(
      reconnectPty({ ...ticket, secret: identity().secret }, stranger.events),
    ).rejects.toThrow();
    expect(stranger.text()).toBe("");
    original.write("still-here\r");
    await vi.waitFor(() => expect(view.text()).toContain("COUNT-1-still-here"));
    let current = original;
    for (let round = 0; round < 2; round++) {
      current.detach!();
      const next = observe();
      current = await reconnectPty(ticket, next.events);
      live.add(current);
      expect(current.pid).toBe(original.pid);
      await vi.waitFor(() =>
        expect(next.text()).toContain("COUNT-1-still-here"),
      );
    }
    await current.setRetention!(null);
    await expect(reconnectPty(ticket, observe().events)).rejects.toThrow();
    current.stop();
    await vi.waitFor(
      () => expect(() => process.kill(current.pid!, 0)).toThrow(),
      { timeout: 4000 },
    );
  },
  12_000,
);
