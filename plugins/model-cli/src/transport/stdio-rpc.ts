import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { spawnCli } from "./launch";
import { cliExitError, cliSpawnError, CliTransportError } from "./cli-transport-error";
import { terminateTree, waitForCliExit } from "./terminate-tree";
import { createInterface } from "node:readline";

export type RpcId = number | string | null;
export class RpcRequestError extends Error {
  constructor(readonly method: string, readonly code: number | null, message: string, readonly failureKind?: string) {
    super(message);
    this.name = "RpcRequestError";
  }
}
export interface RpcMessage {
  /** Local lifetime of an incoming request, supplied by the ACP peer. */
  requestSignal?: AbortSignal;
  /** Local error for a closed transport. Wire data cannot construct an Error instance. */
  transportError?: Error;
  id?: RpcId;
  method?: string;
  params?: Record<string, any>;
  result?: any;
  error?: { message: string; code?: number; data?: unknown };
}
// Outgoing calls use numeric IDs only. The peer can concurrently ask for
// approval with the same ID (including a string spelling) in its own namespace.
export function rpcDestination(message: RpcMessage): number | "incoming" | undefined {
  if (!message || typeof message !== "object" || Array.isArray(message)) return;
  const { id, method } = message;
  if (method === undefined) {
    if (typeof id === "number" && ("result" in message || "error" in message)) return id;
    return;
  }
  if (typeof method !== "string" || !method) return;
  if (id === undefined || typeof id === "number" || typeof id === "string") return "incoming";
}

export function rpcErrorDetail(error: NonNullable<RpcMessage["error"]>) {
  return typeof error.message === "string" ? error.message : "Unknown CLI error";
}

type RpcListener = (message: RpcMessage, bytes?: number) => void;
export interface AgentRpc {
  request<T = any>(
    method: string,
    params?: unknown,
    timeoutMs?: number,
  ): Promise<T>;
  notify(method: string, params?: unknown): void;
  reply(id: RpcId, result: unknown): void;
  reject(id: RpcId, message: string): void;
  subscribe(listener: RpcListener): () => void;
  pauseReading?(): void;
  resumeReading?(): void;
  close(): void;
  waitForExit?(): Promise<void>;
  /** Resolves on actual process and pipe closure, never on a cleanup timeout. */
  readonly processClosed?: Promise<void>;
}
/** A private stdio process, never the desktop daemon or a shell command. */
export class StdioRpc implements AgentRpc {
  private readonly process: ChildProcessWithoutNullStreams;
  readonly processClosed: Promise<void>;
  private sequence = 0;
  private closed = false;
  private readonly listeners = new Set<RpcListener>();
  private readonly pending = new Map<
    number,
    {
      method: string;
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
      /** Reduce provider error data to a known category. Never retain the raw payload. */
      classifyFailure?: (method: string, data: unknown) => string | undefined;
    } = {},
  ) {
    this.process = spawnCli(executable, args, options);
    this.processClosed = new Promise(resolve => this.process.once("close", () => resolve()));
    // Diagnostics may contain private content: drain without exposing them to the UI.
    this.process.stderr.resume();
    const lines = createInterface({ input: this.process.stdout });
    lines.on("line", (line) => {
      if (line.length > (options.maxResponseChars ?? 8_000_000))
        return this.fail(new CliTransportError("CLI_PROTOCOL_INVALID", "CLI response exceeds limit"));
      let message: RpcMessage;
      try {
        message = JSON.parse(line);
        if (!message || typeof message !== "object" || Array.isArray(message))
          throw new Error("Invalid RPC envelope");
      } catch {
        return this.fail(new CliTransportError("CLI_PROTOCOL_INVALID", "Invalid CLI protocol response"));
      }
      const destination = rpcDestination(message);
      if (destination === undefined) return;
      if (typeof destination === "number") {
        const pending = this.pending.get(destination);
        if (!pending) return;
        this.pending.delete(destination);
        clearTimeout(pending.timer);
        if (message.error) pending.reject(new RpcRequestError(
          pending.method, typeof message.error.code === "number" ? message.error.code : null,
          rpcErrorDetail(message.error),
          options.classifyFailure?.(pending.method, message.error.data),
        ));
        else pending.resolve(message.result);
      } else {
        const bytes = Buffer.byteLength(line);
        for (const listener of this.listeners) listener(message, bytes);
      }
    });
    this.process.on("error", error => this.fail(cliSpawnError(error)));
    this.process.on("close", code => this.fail(cliExitError("CLI disconnected", code)));
    this.process.stdin.on("error", (cause) =>
      this.fail(new CliTransportError("CLI_SESSION_DISCONNECTED", "CLI input closed", undefined, undefined, { cause })),
    );
  }
  request<T = any>(
    method: string,
    params: unknown = {},
    timeoutMs = 30_000,
  ): Promise<T> {
    if (this.closed) return Promise.reject(cliExitError("CLI connection closed").forRequest(method));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new CliTransportError("CLI_SESSION_TIMEOUT", `CLI request timed out: ${method}`, method));
      }, timeoutMs);
      this.pending.set(id, { method, resolve, reject, timer });
      this.send({ id, method, params });
    });
  }
  notify(method: string, params: unknown = {}) {
    this.send({ method, params });
  }
  reply(id: RpcId, result: unknown) {
    this.send({ id, result });
  }
  reject(id: RpcId, message: string) {
    this.send({ id, error: { code: -32601, message } });
  }
  pauseReading() {
    if (!this.closed) this.process.stdout.pause();
  }
  resumeReading() {
    if (!this.closed) this.process.stdout.resume();
  }
  subscribe(listener: RpcListener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  close() {
    this.fail(new Error("CLI connection closed"));
  }
  waitForExit(): Promise<void> {
    return waitForCliExit(this.processClosed);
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
      pending.reject(error instanceof CliTransportError ? error.forRequest(pending.method) : error);
    }
    this.pending.clear();
    for (const listener of this.listeners)
      listener({
        method: "connection/closed",
        transportError: error,
        params: { message: error.message },
      });
    this.listeners.clear();
    terminateTree(this.process);
  }
}
