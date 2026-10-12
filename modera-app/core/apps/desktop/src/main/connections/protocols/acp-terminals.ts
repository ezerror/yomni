import { isRemotePath } from "@modera/plugin-sdk/workspace-path";
import { randomUUID } from "node:crypto";
import type { ChildProcess } from "node:child_process";
import {
  isAbsolute,
  relative,
  sep,
  resolve,
} from "@modera/plugin-sdk/workspace-path";
import { realpath } from "@modera/plugin-sdk/workspace-fs";
import type { ModelRequest } from "@modera/contracts";
import type { RuntimePorts } from "../adapter";
import { spawnCli } from "../transport/launch";
import { terminateTree } from "../transport/terminate-tree";

interface Terminal {
  child: ChildProcess;
  chunks: Buffer[];
  truncated: boolean;
  done: Promise<{ exitCode: number | null; signal: string | null }>;
}

/** ACP terminal ownership is per CLI run; cancellation releases every child. */
export class AcpTerminals {
  private readonly items = new Map<string, Terminal>();
  constructor(
    private readonly workspace: string,
    private readonly ports: RuntimePorts,
    private readonly request: ModelRequest,
  ) {}
  private get(id: unknown) {
    const item = this.items.get(String(id));
    if (!item) throw new Error("Unknown ACP terminal");
    return item;
  }
  async create(params: {
    command?: unknown;
    args?: unknown;
    cwd?: unknown;
    env?: unknown;
    outputByteLimit?: unknown;
  }) {
    if (this.items.size >= 8) throw new Error("Too many ACP terminals");
    if (typeof params.command !== "string" || !params.command.trim())
      throw new Error("Invalid ACP terminal command");
    const args = params.args ?? [];
    if (
      !Array.isArray(args) ||
      args.length > 128 ||
      args.some((item) => typeof item !== "string")
    )
      throw new Error("Invalid ACP terminal arguments");
    const cwd =
      isRemotePath(this.workspace) && typeof params.cwd === "string"
        ? resolve(this.workspace, params.cwd)
        : (params.cwd ?? this.workspace);
    if (typeof cwd !== "string" || !isAbsolute(cwd))
      throw new Error("Invalid ACP terminal directory");
    const root = await realpath(this.workspace);
    const actualCwd = await realpath(cwd);
    const inside = relative(root, actualCwd);
    if (
      inside === ".." ||
      inside.startsWith("../") ||
      inside.startsWith("..\\") ||
      isAbsolute(inside)
    )
      throw new Error("ACP terminal directory is outside the workspace");
    const extra = params.env ?? [];
    if (
      !Array.isArray(extra) ||
      extra.length > 64 ||
      extra.some(
        (item) =>
          !item ||
          typeof item.name !== "string" ||
          !/^[A-Za-z_][A-Za-z0-9_]*$/.test(item.name) ||
          typeof item.value !== "string",
      )
    )
      throw new Error("Invalid ACP terminal environment");
    const allowed = await this.ports.approve(
      { type: "acp-terminal", command: params.command, args, cwd: actualCwd },
      this.request,
    );
    if (!allowed) throw new Error("Terminal command declined");
    this.request.signal.throwIfAborted();
    const outputByteLimit = Math.min(
      2 * 1024 * 1024,
      Math.max(1, Number(params.outputByteLimit) || 1024 * 1024),
    );
    const env = { ...process.env };
    for (const entry of extra) env[entry.name] = entry.value;
    const child = spawnCli(params.command, args, { cwd: actualCwd, env });
    const chunks: Buffer[] = [];
    let size = 0;
    let truncated = false;
    const append = (chunk: Buffer) => {
      chunks.push(
        chunk.length > outputByteLimit
          ? chunk.subarray(chunk.length - outputByteLimit)
          : chunk,
      );
      size += chunks.at(-1)!.length;
      if (chunk.length > outputByteLimit) truncated = true;
      while (size > outputByteLimit && chunks.length) {
        const first = chunks.shift()!;
        size -= first.length;
        truncated = true;
      }
    };
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    const done = new Promise<{
      exitCode: number | null;
      signal: string | null;
    }>((resolve) => {
      child.on("error", () => resolve({ exitCode: null, signal: null }));
      child.on("close", (exitCode, signal) =>
        resolve({ exitCode, signal: signal ?? null }),
      );
    });
    const terminalId = randomUUID();
    this.items.set(terminalId, {
      child,
      chunks,
      get truncated() {
        return truncated;
      },
      done,
    });
    return { terminalId };
  }
  output(id: unknown) {
    const item = this.get(id);
    const result: {
      output: string;
      truncated: boolean;
      exitStatus?: { exitCode: number | null; signal: string | null };
    } = {
      output: Buffer.concat(item.chunks).toString("utf8"),
      truncated: item.truncated,
    };
    if (item.child.exitCode !== null || item.child.signalCode !== null)
      result.exitStatus = {
        exitCode: item.child.exitCode,
        signal: item.child.signalCode,
      };
    return result;
  }
  wait(id: unknown) {
    return this.get(id).done;
  }
  kill(id: unknown) {
    terminateTree(this.get(id).child);
    return {};
  }
  release(id: unknown) {
    const item = this.get(id);
    this.items.delete(String(id));
    terminateTree(item.child);
    return {};
  }
  close() {
    for (const item of this.items.values()) terminateTree(item.child);
    this.items.clear();
  }
}
