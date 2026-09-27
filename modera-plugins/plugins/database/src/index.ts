import { realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { Worker } from "node:worker_threads";
import {
  declaredTools,
  type PluginModule,
  type ToolContext,
} from "@modera/plugin-sdk";
import manifest from "../plugin.json";
import { databaseUi } from "./ui";

export interface QueryInput {
  path: string;
  action?: string;
  sql?: string;
  params?: (string | number | null)[];
  limit?: number;
}
export async function databasePath(path: string, context: ToolContext) {
  if (
    !context.workspacePath ||
    typeof path !== "string" ||
    !path ||
    isAbsolute(path) ||
    /^[a-z]:/i.test(path) ||
    path
      .split(/[\\/]/)
      .some((part) => part === ".." || part.toLowerCase() === ".git")
  )
    throw new Error("Select a project-relative database file");
  const root = await realpath(context.workspacePath);
  const target = await realpath(resolve(root, path));
  const suffix = relative(root, target);
  if (
    !suffix ||
    suffix.startsWith("..") ||
    isAbsolute(suffix) ||
    suffix.split(/[\\/]/).some((part) => part.toLowerCase() === ".git") ||
    !(await stat(target)).isFile()
  )
    throw new Error("Database must be a file inside the project");
  return target;
}
export function validateQuery(input: QueryInput, write: boolean) {
  const sql =
    !write && input.action === "schema"
      ? "SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name"
      : input.sql;
  if (typeof sql !== "string" || !sql.trim() || sql.length > 50000)
    throw new Error("SQL is required (up to 50,000 characters)");
  // Keep connection settings, ATTACH, extension loading and explicit transactions outside the SQL surface.
  const allowed = write
    ? /^\s*(?:INSERT\b|UPDATE\b|DELETE\b|CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)\b|ALTER\s+TABLE\b|DROP\s+(?:TABLE|INDEX)\b)/i
    : /^\s*(?:SELECT|WITH)\b/i;
  if (!allowed.test(sql))
    throw new Error("Unsupported SQL statement for this operation");
  const params = input.params ?? [];
  if (
    !Array.isArray(params) ||
    params.length > 500 ||
    params.some(
      (value) =>
        value !== null &&
        typeof value !== "string" &&
        (typeof value !== "number" || !Number.isFinite(value)),
    )
  )
    throw new Error("Invalid query parameters");
  const limit = input.limit ?? 100;
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
    throw new Error("Row limit must be 1–1000");
  return { sql, params, limit, write };
}

export function runQuery(
  workerPath: string,
  data: unknown,
  signal: AbortSignal,
): Promise<unknown> {
  signal.throwIfAborted();
  return new Promise((accept, reject) => {
    const worker = new Worker(workerPath, {
      workerData: data,
      resourceLimits: { maxOldGenerationSizeMb: 64 },
    });
    let settled = false;
    const finish = (error?: Error, result?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      void worker
        .terminate()
        .then(() => (error ? reject(error) : accept(result)));
    };
    const abort = () =>
      finish(
        new Error(
          "Database operation cancelled; verify write outcome before retrying",
        ),
      );
    const timer = setTimeout(
      () =>
        finish(
          new Error(
            "Database operation timed out; verify write outcome before retrying",
          ),
        ),
      10000,
    );
    signal.addEventListener("abort", abort, { once: true });
    worker.once("message", (message) =>
      finish(
        message.error ? new Error(message.error) : undefined,
        message.result,
      ),
    );
    worker.once("error", (error) => finish(error));
    worker.once("exit", () => {
      if (!settled)
        finish(new Error("Database worker exited without a result"));
    });
    if (signal.aborted) abort();
  });
}

export const activate: PluginModule["activate"] = async (host) => {
  if (!host.resourcePath)
    throw new Error("Database worker resources unavailable");
  const workerPath = join(host.resourcePath, "dist", "query.worker.cjs");
  const tools = declaredTools(manifest).map((definition) => ({
    definition,
    isAvailable: (context: ToolContext) => !!context.workspacePath,
    async execute(raw: unknown, context: ToolContext) {
      const input = raw as QueryInput;
      const write = definition.id === "database_write";
      const query = validateQuery(input, write);
      const path = await databasePath(input.path, context);
      const config = await host.config?.read(context.projectId);
      if (config?.values.driver === "service") {
        const driver = host.services?.databaseDriver;
        if (!driver)
          throw new Error(
            "Configured database driver service is unavailable; bind and enable a compatible provider",
          );
        const result = await driver.call(
          write ? "write" : "read",
          {
            path,
            action: !write && input.action === "schema" ? "schema" : "query",
            ...(!write && input.action === "schema" ? {} : { sql: query.sql }),
            params: query.params,
            limit: query.limit,
          },
          {
            projectId: context.projectId,
            sessionId: context.sessionId,
            signal: context.signal,
            timeoutMs: 10000,
          },
        );
        if (
          !result ||
          typeof result !== "object" ||
          JSON.stringify(result).length > 1_000_000
        )
          throw new Error(
            "Database driver returned invalid or oversized results",
          );
        return result;
      }
      return runQuery(
        workerPath,
        { ...query, path },
        AbortSignal.any([host.signal, context.signal]),
      );
    },
  }));
  return {
    tools,
    ui: databaseUi(
      tools.find((tool) => tool.definition.id === "database_read")!.execute,
    ),
  };
};
