import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { once } from "node:events";
import { RpcRequestError } from "../transport/stdio-rpc";
import { CliTransportError, cliExitError, cliSpawnError } from "../transport/cli-transport-error";
import { piProgram } from "./executable";

export type RpcRecord = Record<string, any>;

export function piResponseData(method: string, response: RpcRecord) {
  if (response.success !== true)
    throw new RpcRequestError(method, null,
      typeof response.error === "string"
        ? response.error
        : "Pi could not complete the operation.",
    );
  return response.data;
}

/** Official Pi RPC records, with LF framing and activation-owned process cleanup. */
export class NativePiProcess {
  readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<
    string,
    {
      resolve(value: RpcRecord): void;
      reject(error: Error): void;
      timer?: ReturnType<typeof setTimeout>;
    }
  >();
  private sequence = 0;
  private buffer = "";
  private readonly decoder = new StringDecoder("utf8");
  private eventWork = Promise.resolve();
  private ended = false;
  private closing?: Promise<void>;
  private readonly exited: Promise<unknown>;
  constructor(
    entry: string,
    args: string[],
    cwd: string,
    env: NodeJS.ProcessEnv,
    private readonly onEvent: (event: RpcRecord) => Promise<void> | void,
    private readonly failed: (error: Error) => void,
  ) {
    const program = piProgram(entry);
    this.child = spawn(program.executable, [...program.args, "--mode", "rpc", ...args], {
      cwd,
      env: { ...env, ...nodeEnvironment(program.env) },
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.exited = new Promise<void>((resolve) =>
      this.child.once("close", code => {
        this.ended = true;
        const error = cliExitError("Pi stopped unexpectedly. Retry the conversation.", code);
        for (const job of this.pending.values()) {
          clearTimeout(job.timer);
          job.reject(error);
        }
        this.pending.clear();
        if (!this.closing) this.failed(error);
        resolve();
      }),
    );
    this.child.on("error", error => this.failed(cliSpawnError(error)));
    // Stderr is diagnostic only. Never turn untrusted extension output into a protocol record.
    this.child.stderr.on("data", () => {});
    this.child.stdout.on("data", (chunk: Buffer) => {
      this.buffer += this.decoder.write(chunk);
      if (this.buffer.length > 16 * 1024 * 1024) {
        this.failed(
          new CliTransportError("CLI_PROTOCOL_INVALID", "Pi returned an oversized record. Retry with smaller input."),
        );
        void this.close();
        return;
      }
      let end: number;
      while ((end = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, end).replace(/\r$/, "");
        this.buffer = this.buffer.slice(end + 1);
        if (!line.trim()) continue;
        let record: RpcRecord;
        try {
          record = JSON.parse(line);
        } catch {
          continue;
        }
        if (record.type === "response" && typeof record.id === "string") {
          const job = this.pending.get(record.id);
          if (job) {
            this.pending.delete(record.id);
            clearTimeout(job.timer);
            job.resolve(record);
          }
        } else {
          this.eventWork = this.eventWork
            .then(() => this.onEvent(record))
            .catch((error) => this.failed(error));
        }
      }
    });
  }
  async send(record: RpcRecord): Promise<void> {
    if (this.ended || this.child.stdin.destroyed)
      throw cliExitError("Pi is unavailable. Retry the conversation.");
    if (!this.child.stdin.write(JSON.stringify(record) + "\n"))
      await once(this.child.stdin, "drain");
  }
  request(record: RpcRecord, timeoutMs = 30000): Promise<RpcRecord> {
    const id = `yomni-${++this.sequence}`;
    return new Promise((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              this.pending.delete(id);
              reject(new CliTransportError("CLI_SESSION_TIMEOUT", "Pi did not respond. Retry the operation.", record.type));
            }, timeoutMs)
          : undefined;
      this.pending.set(id, { resolve, reject, ...(timer ? { timer } : {}) });
      void this.send({ ...record, id }).catch((error) => {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      });
    });
  }
  async call(record: RpcRecord, timeoutMs?: number): Promise<any> {
    return piResponseData(record.type, await this.request(record, timeoutMs));
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    return (this.closing = (async () => {
      if (this.ended) return;
      this.child.stdin.end();
      let timer: ReturnType<typeof setTimeout>;
      await Promise.race([
        this.exited,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 3000);
        }),
      ]);
      clearTimeout(timer!);
      if (!this.ended && this.child.pid) {
        if (process.platform === "win32") {
          const kill = spawn(
            "taskkill",
            ["/pid", String(this.child.pid), "/T", "/F"],
            { windowsHide: true, stdio: "ignore" },
          );
          await once(kill, "close").catch(() => {});
        } else {
          try {
            process.kill(-this.child.pid, "SIGKILL");
          } catch {}
        }
        await this.exited;
      }
    })());
  }
}

export async function piCommand(
  entry: string,
  args: string[],
  home: string,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  const program = piProgram(entry);
  const child = spawn(program.executable, [...program.args, ...args], {
    cwd: home,
    env: {
      ...process.env,
      ...nodeEnvironment(program.env),
      PI_CODING_AGENT_DIR: home,
      NO_COLOR: "1",
      FORCE_COLOR: "0",
      GIT_TERMINAL_PROMPT: "0",
    },
    windowsHide: true,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (data: Buffer) => {
    output = (output + data.toString()).slice(-1024 * 1024);
  });
  child.stderr.on("data", () => {});
  const closed = once(child, "close");
  let killing: Promise<void> | undefined;
  const abort = () => {
    killing ??= (async () => {
      if (!child.pid) return;
      if (process.platform === "win32") {
        const kill = spawn(
          "taskkill",
          ["/pid", String(child.pid), "/T", "/F"],
          { windowsHide: true, stdio: "ignore" },
        );
        await once(kill, "close").catch(() => {});
      } else {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {}
      }
    })();
  };
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  let code;
  try {
    [code] = await closed;
  } finally {
    signal.removeEventListener("abort", abort);
    await killing;
  }
  signal.throwIfAborted();
  if (code !== 0)
    throw new Error(
      "Could not read installed Pi packages. Check your Pi CLI and retry.",
    );
  return output;
}

function nodeEnvironment(env: Readonly<Record<string, string | null>>) {
  return Object.fromEntries(Object.entries(env).map(([key, value]) => [key, value ?? undefined]));
}
