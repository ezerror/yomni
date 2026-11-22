import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { spawnCli } from "./launch";
import { terminateTree } from "./terminate-tree";
import { createInterface } from "node:readline";

export interface RpcMessage {
  id?: number | string;
  method?: string;
  params?: Record<string, any>;
  result?: any;
  error?: { message: string };
}
export interface AgentRpc {
  request<T = any>(
    method: string,
    params?: unknown,
    timeoutMs?: number,
  ): Promise<T>;
  notify(method: string, params?: unknown): void;
  reply(id: number | string, result: unknown): void;
  reject(id: number | string, message: string): void;
  subscribe(listener: (message: RpcMessage) => void): () => void;
  close(): void;
  waitForExit?(): Promise<void>;
}
/** A private stdio process, never the desktop daemon or a shell command. */
export class StdioRpc implements AgentRpc {
  private readonly process: ChildProcessWithoutNullStreams;
  private sequence = 0;
  private closed = false;
  private readonly listeners = new Set<(message: RpcMessage) => void>();
  private readonly pending = new Map<
    number,
    {
      resolve(value: any): void;
      reject(error: Error): void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  constructor(
    executable: string,
    args: readonly string[],
    private readonly jsonrpc = true,
    options: {
      cwd?: string;
      env?: NodeJS.ProcessEnv;
      replaceEnv?: boolean;
      maxResponseChars?: number;
    } = {},
  ) {
    this.process = spawnCli(executable, args, options);
    // Diagnostics may contain private content: drain without exposing them to the UI.
    this.process.stderr.resume();
    const lines = createInterface({ input: this.process.stdout });
    lines.on("line", (line) => {
      if (line.length > (options.maxResponseChars ?? 8_000_000))
        return this.fail(new Error("CLI response exceeds limit"));
      let message: RpcMessage;
      try {
        message = JSON.parse(line);
        if (!message || typeof message !== "object" || Array.isArray(message))
          throw new Error("Invalid RPC envelope");
      } catch {
        return this.fail(new Error("Invalid CLI protocol response"));
      }
      if (message.id !== undefined && !message.method) {
        const pending = this.pending.get(Number(message.id));
        if (!pending) return;
        this.pending.delete(Number(message.id));
        clearTimeout(pending.timer);
        if (message.error) pending.reject(new Error(message.error.message));
        else pending.resolve(message.result);
      } else for (const listener of this.listeners) listener(message);
    });
    this.process.on("error", (error) =>
      this.fail(new Error(`Cannot start CLI: ${error.message}`)),
    );
    this.process.on("close", () => this.fail(new Error("CLI disconnected")));
    this.process.stdin.on("error", () =>
      this.fail(new Error("CLI input closed")),
    );
  }
  request<T = any>(
    method: string,
    params: unknown = {},
    timeoutMs = 30_000,
  ): Promise<T> {
    if (this.closed) return Promise.reject(new Error("CLI connection closed"));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CLI request timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ id, method, params });
    });
  }
  notify(method: string, params: unknown = {}) {
    this.send({ method, params });
  }
  reply(id: number | string, result: unknown) {
    this.send({ id, result });
  }
  reject(id: number | string, message: string) {
    this.send({ id, error: { code: -32601, message } });
  }
  subscribe(listener: (message: RpcMessage) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  close() {
    this.fail(new Error("CLI connection closed"));
  }
  async waitForExit(): Promise<void> {
    if (this.process.exitCode !== null || this.process.signalCode !== null)
      return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3000);
      this.process.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  private send(value: unknown) {
    if (!this.closed)
      this.process.stdin.write(
        JSON.stringify(
          this.jsonrpc ? { jsonrpc: "2.0", ...(value as object) } : value,
        ) + "\n",
      );
  }
  private fail(error: Error) {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    for (const listener of this.listeners)
      listener({
        method: "connection/closed",
        params: { message: error.message },
      });
    this.listeners.clear();
    terminateTree(this.process);
  }
}
