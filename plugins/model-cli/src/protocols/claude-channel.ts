import { createInterface } from "node:readline";
import { spawnCli } from "../transport/launch";
import { EventQueue } from "../transport/event-queue";
import { terminateTree } from "../transport/terminate-tree";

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
  private sequence = 0;
  private closed = false;
  private pending = new Map<
    string,
    {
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
  ) {
    this.child = spawn(
      executable,
      [...CLAUDE_STREAM_ARGS, ...args],
      { ...(cwd ? { cwd } : {}), ...(env ? { env, replaceEnv: true } : {}) },
    );
    this.lines = createInterface({ input: this.child.stdout });
    this.lines.on("line", (line) => {
      try {
        if (line.length > 8_000_000)
          throw new Error("Claude event exceeds limit");
        const message = JSON.parse(line);
        if (!message || typeof message !== "object")
          throw new Error("Invalid Claude event");
        if (message.type !== "control_response") {
          this.events.push(message);
          return;
        }
        const response = message.response;
        const pending = this.pending.get(response?.request_id);
        if (!pending) return;
        this.pending.delete(response.request_id);
        clearTimeout(pending.timer);
        if (response.subtype !== "success")
          pending.reject(new Error(String(response.error)));
        else pending.resolve(response.response ?? {});
      } catch (error) {
        this.close(
          error instanceof Error ? error : new Error("Invalid Claude event"),
        );
      }
    });
    this.child.on("error", (error) => this.close(error));
    this.child.on("close", () =>
      this.close(new Error("Claude CLI disconnected")),
    );
    this.child.stdin.on("error", (error) => this.close(error));
  }
  request<T = any>(subtype: string, params: object = {}): Promise<T> {
    if (this.closed)
      return Promise.reject(new Error("Claude CLI connection closed"));
    const id = String(++this.sequence);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Claude control request timed out: ${subtype}`));
      }, 30_000);
      this.pending.set(id, { resolve, reject, timer });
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
  async interrupt(): Promise<boolean> {
    // A successful control response only acknowledges the stop request.
    // Unsent messages must never be treated as a cancelled execution.
    const receipt = await this.request<{ still_queued?: unknown }>("interrupt");
    return Array.isArray(receipt.still_queued) && receipt.still_queued.length === 0;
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
  close(error = new Error("Claude CLI connection closed")) {
    if (this.closed) return;
    this.closed = true;
    this.events.fail(error);
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.lines.close();
    terminateTree(this.child);
  }
}
