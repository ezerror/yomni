import { traceTerminalResize } from "../terminal/resize-diagnostics";
import {
  spawn,
  isRemoteProcess,
  type ChildProcess,
} from "@modera/plugin-sdk/workspace-process";
import { isRemotePath, join } from "@modera/plugin-sdk/workspace-path";
import { remoteTransport } from "@modera/plugin-sdk/workspace-transport";
import * as pty from "node-pty";

export interface ProcessStart {
  mode: "pipe" | "pty";
  executable: string;
  args?: string[];
  cwd: string;
  scope?: "session" | "project";
  stdin?: boolean;
  cols?: number;
  rows?: number;
  timeoutMs?: number;
}
export interface ProcessHandle {
  pid?: number | undefined;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  stop(): void;
}
export interface ProcessEvents {
  output(stream: "stdout" | "stderr" | "pty", data: string): void;
  exit(code: number | null, signal?: string): void;
}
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
  const killer = spawn(
    join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"),
    ["/PID", String(child.pid), "/T", "/F"],
    { windowsHide: true, stdio: "ignore" },
  );
  const timer = setTimeout(() => {
    killer.kill();
    child.kill();
  }, 2000);
  timer.unref();
  killer.once("error", () => {
    clearTimeout(timer);
    child.kill();
  });
  killer.once("close", () => clearTimeout(timer));
}
/** OS/SSH handles never leave the host. Each adapter reports one final close. */
export async function startProcess(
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
  if (input.mode === "pty") {
    const raw = isRemotePath(input.cwd)
      ? await remoteTransport().pty(
          input.cwd,
          input.cols ?? 100,
          input.rows ?? 30,
        )
      : pty.spawn(input.executable, input.args ?? [], {
          cwd: input.cwd,
          cols: input.cols ?? 100,
          rows: input.rows ?? 30,
          name: "xterm-256color",
          env: { ...env, TERM: "xterm-256color", COLORTERM: "truecolor" },
          useConpty: process.platform === "win32",
        });
    let lastResizeAt = -Infinity;
    const output = raw.onData((data) => {
      if (performance.now() - lastResizeAt < 1500)
        traceTerminalResize("native.output", {
          pid: raw.pid,
          chars: data.length,
        });
      events.output("pty", data);
    });
    const exit = raw.onExit(({ exitCode, signal }) => {
      output.dispose();
      exit.dispose();
      events.exit(exitCode, signal === undefined ? undefined : String(signal));
    });
    return {
      pid: raw.pid,
      write: (data) => raw.write(data),
      resize: (cols, rows) => {
        // ConPTY may redraw even for an unchanged size; compare at the handle
        // so both commands and native port callers share the same protection.
        lastResizeAt = performance.now();
        traceTerminalResize("native.resize", {
          pid: raw.pid,
          cols,
          rows,
          oldCols: raw.cols,
          oldRows: raw.rows,
        });
        if (raw.cols === cols && raw.rows === rows) {
          traceTerminalResize("native.skipped", { pid: raw.pid, cols, rows });
          return;
        }
        raw.resize(cols, rows);
        traceTerminalResize("native.done", {
          pid: raw.pid,
          cols: raw.cols,
          rows: raw.rows,
        });
      },
      stop: () => raw.kill(),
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
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdin?.on("error", () => {
    /* The process may close its input before exiting. */
  });
  child.stdout?.on("data", (data: string) => events.output("stdout", data));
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
    resize: () => {
      throw new Error("Only PTY processes support resize");
    },
    stop: () => stopProcessTree(child),
  };
}
