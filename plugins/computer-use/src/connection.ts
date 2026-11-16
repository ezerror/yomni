import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { execFile } from "node:child_process";
import { join } from "node:path";
import Ajv, { type ValidateFunction } from "ajv";
import type { DriverResult } from "./result";
import { DRIVER_VERSION } from "./driver-install";

export interface DriverTool { name: string; description?: string; inputSchema: Record<string, unknown> }
export interface Connection {
  tools: DriverTool[];
  call(name: string, args: Record<string, unknown>, signal: AbortSignal, timeout: number): Promise<DriverResult>;
  close(): Promise<void>;
}
export type ConnectionFactory = (path: string, signal: AbortSignal) => Promise<Connection>;

export const connectDriver: ConnectionFactory = async (path, signal) => {
  const transport = new StdioClientTransport({
    command: path, args: ["mcp"], stderr: "pipe",
    // Never inherit arbitrary CUA permission overrides or the host's API credentials.
    env: { ...getDefaultEnvironment(), CUA_DRIVER_PERMISSION_MODE: "standard", DO_NOT_TRACK: "1", CUA_DRIVER_TELEMETRY: "0" },
  });
  transport.stderr?.on("data", () => {});
  const client = new Client({ name: "yomni-computer-use", version: "0.1.0" });
  const ajv = new Ajv({ strict: false, allErrors: true });
  const validators = new Map<string, ValidateFunction>();
  let closing: Promise<void> | undefined;
  let dead = false;
  const close = () => closing ??= (async () => {
    dead = true;
    const pid = transport.pid;
    // On Windows terminate our own direct runtime tree, including UIA workers, before
    // releasing the operation lock. Never terminate another installed daemon by name.
    if (process.platform === "win32" && pid) await new Promise<void>((done) => {
      execFile(join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"), ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 5000 }, () => done());
    });
    await client.close();
  })();
  client.onclose = () => { dead = true; };
  const abort = () => { void close().catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    await client.connect(transport, { timeout: 20000, signal });
    if (client.getServerVersion()?.version !== DRIVER_VERSION) throw new Error(`DRIVER_VERSION_MISMATCH: this plugin requires Cua Driver ${DRIVER_VERSION}; select the managed driver in settings.`);
    const tools: DriverTool[] = [];
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      const page = await client.listTools(cursor ? { cursor } : {}, { timeout: 15000, signal });
      tools.push(...page.tools);
      if (tools.length > 200) throw new Error("DRIVER_TOOL_LIMIT");
      cursor = page.nextCursor;
      if (cursor && seen.has(cursor)) throw new Error("DRIVER_REPEATED_CURSOR");
      if (cursor) seen.add(cursor);
    } while (cursor);
    return {
      tools, close,
      async call(name, args, callSignal, timeout) {
        if (dead) throw new Error("DRIVER_DISCONNECTED: reconnect and observe before taking another action.");
        const tool = tools.find((t) => t.name === name);
        if (!tool) throw new Error(`DRIVER_TOOL_UNAVAILABLE: ${name}`);
        let validate = validators.get(name);
        if (!validate) { validate = ajv.compile(tool.inputSchema); validators.set(name, validate); }
        if (!validate(args)) throw new Error(`INVALID_DRIVER_ARGUMENTS: ${ajv.errorsText(validate.errors)}`);
        callSignal.throwIfAborted();
        try {
          return await client.callTool({ name, arguments: args }, undefined, { signal: callSignal, timeout }) as DriverResult;
        } catch (error) {
          await close();
          throw new Error(`DRIVER_CALL_INTERRUPTED: execution outcome may be unknown; do not replay actions. Reconnect and observe. ${error instanceof Error ? error.message : String(error)}`);
        }
      },
    };
  } catch (error) {
    await close();
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
  }
};
