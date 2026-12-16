import { cliExitError, cliSpawnError, CliTransportError } from "../transport/cli-transport-error";
import { RpcRequestError } from "../transport/stdio-rpc";
import { createInterface } from "node:readline";
import { spawnCli } from "../transport/launch";
import { EventQueue } from "../transport/event-queue";
import { terminateTree, waitForCliExit } from "../transport/terminate-tree";

export interface ClaudeModelInfo {
  value: string;
  displayName: string;
  supportsEffort?: boolean;
  supportedEffortLevels?: string[];
}
export const CLAUDE_STREAM_ARGS = [
  "-p",
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
  "--verbose",
  "--permission-mode",
  "default",
  "--permission-prompt-tool",
  "stdio",
];
/** Claude control frames are not JSON-RPC; keep this wire format outside connection management. */
export class ClaudeChannel {
  readonly events = new EventQueue<Record<string, any>>();
  private readonly child: ReturnType<typeof spawnCli>;
  private readonly lines: ReturnType<typeof createInterface>;
  private readonly exited: Promise<void>;
  private sequence = 0;
  // A startup refusal may arrive before initialize() has registered its
  // request. Keep the first reason for requests that race with close.
  private closed?: Error;
  private pending = new Map<
    string,
    {
      subtype: string;
      resolve(value: any): void;
      reject(error: Error): void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  constructor(
    executable: string,
    args: string[] = [],
    cwd?: string,
    spawn = spawnCli,
    env?: NodeJS.ProcessEnv,
    observe?: (message: Record<string, unknown>) => void,
  ) {
    this.child = spawn(
      executable,
      [...CLAUDE_STREAM_ARGS, ...args],
      { ...(cwd ? { cwd } : {}), ...(env ? { env, replaceEnv: true } : {}) },
    );
    // Subscribe before the first frame. A rejected startup can close the
    // channel before initialize() or the outer finally block is entered.
    this.exited = this.child.pid
      ? new Promise(resolve => this.child.once("close", () => resolve()))
      : Promise.resolve();
    this.lines = createInterface({ input: this.child.stdout });
    this.lines.on("line", (line) => {
      let message: Record<string, any>;
      try {
        if (line.length > 8_000_000) throw new Error("Claude event exceeds limit");
        message = JSON.parse(line);
        if (!message || typeof message !== "object" || Array.isArray(message))
          throw new Error("Invalid Claude event");
      } catch (cause) {
        this.close(new CliTransportError("CLI_PROTOCOL_INVALID",
          line.length > 8_000_000 ? "Claude event exceeds limit" : "Invalid Claude event",
          undefined, undefined, { cause }));
        return;
      }
      try {
        if (message.type !== "control_response") {
          observe?.(message);
          this.events.push(message);
          return;
        }
        const response = message.response;
        const pending = this.pending.get(response?.request_id);
        if (!pending) return;
        this.pending.delete(response.request_id);
        clearTimeout(pending.timer);
        if (response.subtype !== "success")
          pending.reject(new RpcRequestError(pending.subtype, null, String(response.error)));
        else pending.resolve(response.response ?? {});
      } catch (error) {
        // A startup observer can reject a valid frame (e.g. a missing session).
        // Preserve its typed refusal so the owner can decide whether to reopen.
        this.close(error instanceof Error ? error : new Error("Invalid Claude event"));
      }
    });
    this.child.on("error", (error) => this.close(cliSpawnError(error)));
    this.child.on("close", code => this.close(cliExitError("Claude CLI disconnected", code)));
    this.child.stdin.on("error", (error) => this.close(error));
  }
  request<T = any>(subtype: string, params: object = {}): Promise<T> {
    if (this.closed) return Promise.reject(this.closed);
    const id = String(++this.sequence);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new CliTransportError("CLI_SESSION_TIMEOUT", `Claude control request timed out: ${subtype}`, subtype));
      }, 30_000);
      this.pending.set(id, { subtype, resolve, reject, timer });
      this.send({
        type: "control_request",
        request_id: id,
        request: { subtype, ...params },
      });
    });
  }
  initialize() {
    return this.request<{ models?: ClaudeModelInfo[] }>("initialize", {
      hooks: null,
    });
  }
  get writable() {
    return !this.closed && this.child.stdin.writable;
  }
  send(message: object) {
    if (!this.closed) this.child.stdin.write(JSON.stringify(message) + "\n");
  }
  reply(requestId: string, response: object) {
    this.send({
      type: "control_response",
      response: { subtype: "success", request_id: requestId, response },
    });
  }
  reject(requestId: string) {
    this.send({
      type: "control_response",
      response: {
        subtype: "error",
        request_id: requestId,
        error: "Unsupported client capability",
      },
    });
  }
  waitForExit() {
    return waitForCliExit(this.exited);
  }
  close(error = new Error("Claude CLI connection closed")) {
    if (this.closed) return;
    this.closed = error;
    this.events.fail(error);
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error instanceof CliTransportError ? error.forRequest(pending.subtype) : error);
    }
    this.pending.clear();
    this.lines.close();
    terminateTree(this.child);
  }
}
