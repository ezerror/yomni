import {
  spawn,
  isRemoteProcess,
  type ChildProcess,
} from "@yomni/plugin-sdk/workspace-process";
import { isRemotePath, join } from "@yomni/plugin-sdk/workspace-path";
import { remoteTransport } from "@yomni/plugin-sdk/workspace-transport";
import type { WorkspacePty } from "@yomni/plugin-sdk/workspace-transport";
import * as pty from "node-pty";
import { observeWindowsPty } from "./windows-pty";
import { startIsolatedPty } from "./pty-host";
import type { PtyTicket } from "./pty-protocol";

// node-pty 1.1 treats literal outer quotes as already quoted when deciding
// whether to group an argument, then escapes those same quotes. Its Windows
// string overload accepts a native command line (without the executable).
function ptyArguments(args: string[]): string[] | string {
  if (
    process.platform !== "win32" ||
    !args.some(
      (value) =>
        value.startsWith('"') && value.endsWith('"') && /[ \t]/.test(value),
    )
  )
    return args;

  return args
    .map((value) => {
      const grouped = !value || /[ \t]/.test(value);
      let result = grouped ? '"' : "";
      let slashes = 0;
      for (const char of value) {
        if (char === "\\") {
          slashes++;
          continue;
        }
        // A literal quote consumes one escape, and each preceding backslash
        // needs a second backslash only immediately before a quote.
        result += "\\".repeat(char === '"' ? slashes * 2 + 1 : slashes) + char;
        slashes = 0;
      }
      return (
        result +
        "\\".repeat(grouped ? slashes * 2 : slashes) +
        (grouped ? '"' : "")
      );
    })
    .join(" ");
}

export interface ProcessStart {
  mode: "pipe" | "pty";
  executable: string;
  args?: string[];
  cwd: string;
  scope?: "session" | "project";
  lifetime?: "scope" | "request";
  stdin?: boolean;
  maxBufferChars?: number;
  stdoutEncoding?: "utf8" | "base64";
  env?: Record<string, string | null>;
  cols?: number;
  rows?: number;
  timeoutMs?: number;
  /** Optional stable identity for a session-scoped local terminal. */
  terminalKey?: string;
  waitForSize?: boolean;
}
export interface ProcessHandle {
  pid?: number | undefined;
  write(data: string): void;
  /** Finish bounded pipe input once; resolves after the writable has flushed. */
  sendInput?(data: string, signal: AbortSignal): Promise<void>;
  closeStdin?(): void;
  resize(cols: number, rows: number): void;
  remoteConnection?: WorkspacePty["remoteConnection"];
  forwardLoopback?: WorkspacePty["forwardLoopback"];
  setOutputPaused?(paused: boolean): void;
  setRetention?(ticket: PtyTicket | null): Promise<void>;
  detach?(): void;
  initialSize?: { cols: number; rows: number };
  frame?: import("@yomni/contracts").TerminalReplayFrame;
  clearScrollback?(through: number): void;
  hasExited?(): boolean;
  stop(): void;
}
export interface ProcessEvents {
  replayFrom?(offset: number): void;
  output(stream: "stdout" | "stderr" | "pty", data: string): void;
  exit(code: number | null, signal?: string): void;
}
/** The child closed its input; its eventual exit, output and deadline remain authoritative. */
export class ProcessInputClosedError extends Error {
  constructor(cause?: unknown) {
    super("Process input closed before delivery", { cause });
    this.name = "ProcessInputClosedError";
  }
}
const inputClosedCodes = new Set([
  "EPIPE",
  "EOF",
  "ERR_STREAM_DESTROYED",
  "ERR_STREAM_PREMATURE_CLOSE",
  "ERR_STREAM_WRITE_AFTER_END",
]);
export function stopProcessTree(child: ChildProcess): void {
  if (isRemoteProcess(child)) {
    child.kill();
    return;
  }
  if (!child.pid) return;
  if (process.platform !== "win32") {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
    return;
  }
  stopWindowsProcessTree(child.pid, () => {
    if (child.exitCode == null && child.signalCode == null) child.kill();
  });
}
function stopWindowsProcessTree(pid: number, fallback: () => void): void {
  let killer: ChildProcess;
  try {
    killer = spawn(
      join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"),
      ["/PID", String(pid), "/T", "/F"],
      { windowsHide: true, stdio: "ignore" },
    );
  } catch {
    fallback();
    return;
  }
  let fellBack = false;
  const fail = () => {
    clearTimeout(timer);
    if (fellBack) return;
    fellBack = true;
    fallback();
  };
  const timer = setTimeout(() => {
    killer.kill();
    fail();
  }, 2000);
  timer.unref();
  killer.once("error", fail);
  killer.once("close", (code) => {
    clearTimeout(timer);
    if (code !== 0) fail();
  });
}
/** OS/SSH handles never leave the host. Each adapter reports one final close. */
export async function startProcess(
  input: ProcessStart,
  events: ProcessEvents,
  workerFile = join(__dirname, "pty-host.worker.cjs"),
): Promise<ProcessHandle> {
  if (
    input.mode === "pty" &&
    (process.platform === "win32" || !!input.terminalKey) &&
    !isRemotePath(input.cwd)
  )
    return startIsolatedPty(input, events, workerFile);
  return startNativeProcess(input, events);
}

/** Local worker entry and the in-process adapters for pipes, POSIX and SSH. */
export async function startNativeProcess(
  input: ProcessStart,
  events: ProcessEvents,
): Promise<ProcessHandle> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key, value]) =>
        value !== undefined &&
        !["NODE_ENV", "NODE_OPTIONS", "ELECTRON_RUN_AS_NODE"].includes(
          key.toUpperCase(),
        ),
    ),
  ) as Record<string, string>;
  for (const [key, value] of Object.entries(input.env ?? {})) {
    if (value === null) delete env[key];
    else env[key] = value;
  }
  if (input.mode === "pty") {
    const remote = isRemotePath(input.cwd);
    const raw = remote
      ? await remoteTransport().pty(
          input.cwd,
          input.cols ?? 100,
          input.rows ?? 30,
        )
      : pty.spawn(input.executable, ptyArguments(input.args ?? []), {
          cwd: input.cwd,
          cols: input.cols ?? 100,
          rows: input.rows ?? 30,
          name: "xterm-256color",
          env: { ...env, TERM: "xterm-256color", COLORTERM: "truecolor" },
          useConpty: process.platform === "win32",
          useConptyDll: process.platform === "win32",
        });
    let exited = false,
      stopping = false,
      paused = false;
    let exit: { dispose(): void } | undefined;
    const emit = (data: string) => events.output("pty", data);
    const windows =
      !remote && process.platform === "win32"
        ? observeWindowsPty(
            raw as pty.IPty,
            emit,
            () => {
              stop();
              close(undefined, "error");
            },
            input.waitForSize,
          )
        : undefined;
    const output = raw.onData((data) => {
      if (exited) return;
      if (windows) windows.output(data);
      else emit(data);
    });
    function close(exitCode: number | undefined, signal?: string) {
      if (exited) return;
      exited = true;
      output.dispose();
      exit?.dispose();
      if (windows) windows.close(exitCode, (code) => events.exit(code, signal));
      else events.exit(exitCode ?? null, signal);
    }
    exit = raw.onExit(({ exitCode, signal }) =>
      close(exitCode, signal === undefined ? undefined : String(signal)),
    );
    if (exited) exit.dispose();
    const ended = () => exited || windows?.exited();
    function stop() {
      if (stopping || exited) return;
      stopping = true;
      if (paused && "resume" in raw) raw.resume();
      if (ended()) return;
      if (remote || process.platform !== "win32") {
        raw.kill();
        return;
      }
      // The owned tree stop is independent of first data and never asks
      // node-pty to target a console after the native shell has exited.
      stopWindowsProcessTree(raw.pid, () => {
        if (ended()) return;
        try {
          process.kill(raw.pid);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH")
            console.error("[ProcessAdapter] PTY stop failed", raw.pid, error);
        }
      });
    }
    return {
      pid: raw.pid,
      hasExited: () => !!ended(),
      ...(windows
        ? {
            clearScrollback: () => {
              if (!stopping && !ended() && "clear" in raw) raw.clear();
            },
          }
        : {}),
      ...("remoteConnection" in raw && raw.remoteConnection
        ? { remoteConnection: raw.remoteConnection.bind(raw) }
        : {}),
      ...("forwardLoopback" in raw && raw.forwardLoopback
        ? { forwardLoopback: raw.forwardLoopback.bind(raw) }
        : {}),
      write: (data) => {
        if (stopping || ended()) throw new ProcessInputClosedError();
        windows?.beforeInput();
        raw.write(data);
      },
      ...(!remote && "pause" in raw && "resume" in raw
        ? {
            setOutputPaused: (value: boolean) => {
              if (!exited && !stopping && value !== paused) {
                paused = value;
                if (paused) raw.pause();
                else raw.resume();
              }
            },
          }
        : {}),
      resize: (cols, rows) => {
        // ConPTY may redraw even for an unchanged size; compare at the handle
        // so both commands and native port callers share the same protection.
        if (stopping || ended()) return;
        if (windows) return windows.resize(cols, rows);
        if (raw.cols === cols && raw.rows === rows) return;
        raw.resize(cols, rows);
      },
      stop,
    };
  }
  const child = spawn(input.executable, input.args ?? [], {
    cwd: input.cwd,
    env,
    windowsHide: true,
    detached: process.platform !== "win32",
    stdio: [input.stdin ? "pipe" : "ignore", "pipe", "pipe"],
  });
  let closed = false;
  let tailTimer: ReturnType<typeof setTimeout> | undefined;
  const finish = (code: number | null, signal?: string) => {
    if (closed) return;
    closed = true;
    clearTimeout(tailTimer);
    child.stdout?.destroy();
    child.stderr?.destroy();
    child.stdin?.destroy();
    events.exit(code, signal);
  };
  if (input.stdoutEncoding !== "base64") child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdin?.on("error", () => {
    /* The process may close its input before exiting. */
  });
  child.stdout?.on("data", (data: string | Buffer) =>
    events.output(
      "stdout",
      Buffer.isBuffer(data) ? data.toString("base64") + "\n" : data,
    ),
  );
  child.stderr?.on("data", (data: string) => events.output("stderr", data));
  child.once("close", (code, signal) => finish(code, signal ?? undefined));
  child.once("exit", (code, signal) => {
    tailTimer = setTimeout(() => {
      stopProcessTree(child);
      finish(code, signal ?? undefined);
    }, 1000);
    tailTimer.unref();
  });
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", (error) => {
      finish(null, "error");
      reject(error);
    });
  });
  return {
    pid: child.pid,
    write: (data) => {
      if (!child.stdin || child.stdin.destroyed)
        throw new Error("Process input unavailable");
      child.stdin.write(data);
    },
    sendInput: (data, signal) =>
      new Promise<void>((resolve, reject) => {
        const stdin = child.stdin;
        if (!stdin || stdin.destroyed || stdin.writableEnded) {
          reject(
            !stdin
              ? new Error("Process input unavailable")
              : new ProcessInputClosedError(),
          );
          return;
        }
        let settled = false;
        const done = (error?: unknown) => {
          if (settled) return;
          settled = true;
          stdin.removeListener("error", failed);
          stdin.removeListener("close", closed);
          signal.removeEventListener("abort", aborted);
          if (error !== undefined) reject(error);
          else resolve();
        };
        const failed = (error: Error) =>
          done(
            inputClosedCodes.has((error as NodeJS.ErrnoException).code ?? "")
              ? new ProcessInputClosedError(error)
              : error,
          );
        const closed = () => done(new ProcessInputClosedError());
        const aborted = () => {
          // Cancels queued bytes as well as the wait; process lifetime is managed above.
          done(signal.reason);
          stdin.destroy();
        };
        stdin.once("error", failed);
        stdin.once("close", closed);
        signal.addEventListener("abort", aborted, { once: true });
        if (signal.aborted) {
          aborted();
          return;
        }
        try {
          // One UTF-8 encoding preserves surrogate pairs. Node handles partial OS writes.
          stdin.end(data, "utf8", (error?: Error | null) =>
            error ? failed(error) : done(),
          );
        } catch (error) {
          if (error instanceof Error) failed(error);
          else done(error);
        }
      }),
    closeStdin: () => child.stdin?.end(),
    resize: () => {
      throw new Error("Only PTY processes support resize");
    },
    stop: () => stopProcessTree(child),
  };
}
