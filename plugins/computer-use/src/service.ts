import type { AgentPluginCapabilities } from "@anypal/plugin-sdk/agent";

import type { PluginContext } from "@anypal/plugin-sdk";
import type { ToolContext } from "@anypal/plugin-sdk/agent";
import { configuration } from "./config";
import {
  connectDriver,
  type Connection,
  type ConnectionFactory,
} from "./connection";
import { DRIVER_VERSION, installDriver, resolveDriver } from "./driver-install";
import {
  ACTIONS,
  OBSERVATIONS,
  object,
  validateOperation,
  type Observation,
} from "./policy";
import { normalizeResult, resultData } from "./result";

type DomainPluginContext = PluginContext & AgentPluginCapabilities;

interface Session {
  connection: Connection;
  path: string;
  touched: number;
  observations: Map<string, Observation>;
  controller: AbortController;
  off: () => void;
}
export class ComputerService {
  private sessions = new Map<string, Session>();
  private tail: Promise<unknown> = Promise.resolve();
  private generation = 0;
  private paused = false;
  private disposed = false;
  private deleted = new Set<string>();
  private timer: ReturnType<typeof setInterval>;
  private active?: {
    key: string;
    operation: string;
    startedAt: number;
    controller: AbortController;
  };
  private history: { operation: string; status: string; at: number }[] = [];
  constructor(
    private host: DomainPluginContext,
    private factory: ConnectionFactory = connectDriver,
  ) {
    this.timer = setInterval(() => {
      if (this.active) return;
      for (const [key, session] of this.sessions)
        if (Date.now() - session.touched > 5 * 60000)
          void this.release(key).catch(() => {});
    }, 30000);
    this.timer.unref();
    host.signal.addEventListener(
      "abort",
      () => {
        void this.dispose().catch(() => {});
      },
      { once: true },
    );
  }
  private sessionKey(context: ToolContext) {
    return JSON.stringify([context.projectId ?? null, context.sessionId]);
  }
  private async release(key: string) {
    const session = this.sessions.get(key);
    if (!session) return;
    this.sessions.delete(key);
    session.off();
    session.controller.abort();
    await session.connection.close();
  }
  async forget(projectId: string | undefined, sessionId: string) {
    const key = JSON.stringify([projectId ?? null, sessionId]);
    this.deleted.add(key);
    if (this.active?.key === key)
      this.active.controller.abort(new Error("Conversation deleted"));
    await this.release(key);
  }
  async stop() {
    this.paused = true;
    this.generation++;
    this.active?.controller.abort(new Error("Stopped by user"));
    await Promise.all(
      [...this.sessions.keys()].map((key) => this.release(key)),
    );
    return { paused: true };
  }
  resume() {
    if (this.disposed) throw new Error("PLUGIN_DISABLED");
    this.paused = false;
    return { paused: false };
  }
  async dispose() {
    this.disposed = true;
    clearInterval(this.timer);
    await this.stop();
  }
  async status(context: ToolContext) {
    const config = configuration((await this.host.config?.read())?.values);
    let path: string | undefined, error: string | undefined;
    try {
      path = await resolveDriver(this.host.storagePath, config.driverPath);
    } catch (cause) {
      error = String(cause);
    }
    return {
      installed: !!path,
      path,
      requiredVersion: DRIVER_VERSION,
      platform: process.platform,
      managedInstallAvailable:
        process.platform === "win32" && ["x64", "arm64"].includes(process.arch),
      paused: this.paused,
      connections: this.sessions.size,
      active: this.active
        ? { operation: this.active.operation, startedAt: this.active.startedAt }
        : null,
      history: this.history.slice(-20).reverse(),
      error,
      mode: config.allowForeground ? "foreground-available" : "background",
      allowDesktop: config.allowDesktop,
      allowClipboard: config.allowClipboard,
      hint: path
        ? "Run computer_observe/check_permissions to verify native access. Installed does not mean permissions are granted."
        : "Open Computer Use settings and install the pinned driver or choose an existing executable.",
    };
  }
  async install(context: ToolContext) {
    return installDriver(
      this.host.storagePath,
      AbortSignal.any([
        context.signal,
        this.host.signal,
        AbortSignal.timeout(115000),
      ]),
    );
  }
  execute(
    kind: "tools" | "observe" | "action" | "release",
    input: unknown,
    context: ToolContext,
  ): Promise<unknown> {
    const generation = this.generation;
    const work = this.tail
      .catch(() => {})
      .then(async () => {
        context.signal.throwIfAborted();
        this.host.signal.throwIfAborted();
        if (kind === "release") {
          await this.release(this.sessionKey(context));
          return { released: true };
        }
        if (this.deleted.has(this.sessionKey(context)))
          throw new Error("CONVERSATION_DELETED");
        if (this.paused || generation !== this.generation || this.disposed)
          throw new Error(
            "COMPUTER_USE_STOPPED: resume from settings; the agent cannot resume itself.",
          );
        const controller = new AbortController();
        const scope = this.host.resources?.signal(context) ?? this.host.signal;
        const signal = AbortSignal.any([
          context.signal,
          this.host.signal,
          scope,
          controller.signal,
        ]);
        const key = this.sessionKey(context);
        this.active = {
          key,
          operation: kind,
          startedAt: Date.now(),
          controller,
        };
        try {
          const config = configuration(
            (await this.host.config?.read())?.values,
          );
          const path = await resolveDriver(
            this.host.storagePath,
            config.driverPath,
          );
          if (!path)
            throw new Error(
              "DRIVER_NOT_INSTALLED: open Computer Use settings to install or select Cua Driver.",
            );
          let session = this.sessions.get(key);
          if (session && session.path !== path) {
            await this.release(key);
            session = undefined;
          }
          if (!session) {
            if (this.sessions.size >= 4)
              await this.release(
                [...this.sessions.entries()].sort(
                  (a, b) => a[1].touched - b[1].touched,
                )[0]![0],
              );
            const connection = await this.factory(path, signal);
            if (signal.aborted) {
              await connection.close();
              signal.throwIfAborted();
            }
            const lifetime = new AbortController();
            const revoke = () => {
              lifetime.abort();
              void this.release(key).catch(() => {});
            };
            scope.addEventListener("abort", revoke, { once: true });
            session = {
              connection,
              path,
              touched: Date.now(),
              observations: new Map(),
              controller: lifetime,
              off: () => scope.removeEventListener("abort", revoke),
            };
            this.sessions.set(key, session);
          }
          session.touched = Date.now();
          const raw = object(input);
          if (kind === "tools") {
            const names: readonly string[] = [...OBSERVATIONS, ...ACTIONS];
            const selected =
              typeof raw.operation === "string" ? raw.operation : undefined;
            if (selected && !names.includes(selected))
              throw new Error("OPERATION_NOT_ALLOWED");
            const tools = session.connection.tools.filter((t) =>
              names.includes(t.name),
            );
            if (selected) {
              const tool = tools.find((t) => t.name === selected);
              if (!tool) throw new Error("DRIVER_TOOL_UNAVAILABLE");
              return {
                ...tool,
                policy:
                  "PAL requires an exact pid + window_id even for element tokens. Omit session and screenshot_out_file. Read a fresh snapshot before each action. Coordinates are returned screenshot pixels. Desktop/foreground/clipboard require settings.",
              };
            }
            return {
              tools: tools.map((t) => ({
                operation: t.name,
                kind: (OBSERVATIONS as readonly string[]).includes(t.name)
                  ? "observe"
                  : "action",
              })),
              hint: "Call computer_tools with operation to get the current input schema.",
            };
          }
          const name = String(raw.operation ?? "");
          this.active.operation = name;
          const mutate = kind === "action";
          const prepared = validateOperation(
            name,
            raw.arguments,
            mutate,
            config,
            session.observations,
          );
          // An action can alter any window; invalidate every conversation's old observations
          // before dispatch, even when delivery later reports an error or becomes uncertain.
          if (mutate)
            for (const value of this.sessions.values())
              value.observations.clear();
          else if (prepared.key) session.observations.delete(prepared.key);
          const result = await session.connection.call(
            name,
            prepared.args,
            AbortSignal.any([signal, session.controller.signal]),
            config.timeoutMs,
          );
          signal.throwIfAborted();
          const data = resultData(result);
          if (!mutate && prepared.key && !result.isError) {
            session.observations.set(prepared.key, {
              key: prepared.key,
              at: Date.now(),
              ...(typeof data.snapshot_id === "string"
                ? { snapshotId: data.snapshot_id }
                : {}),
              ...(typeof data.capture_id === "string"
                ? { captureId: data.capture_id }
                : {}),
            });
          }
          this.record(name, result.isError ? "error" : "completed");
          return {
            operation: name,
            ...normalizeResult(result),
            ...(mutate
              ? {
                  next: "Observe the target again to verify the effect before another action. Delivery alone does not prove success.",
                }
              : {}),
          };
        } catch (error) {
          this.record(this.active?.operation ?? kind, "error");
          // Connection errors are never retried. Release also revokes snapshot tokens.
          await this.release(key);
          throw error;
        } finally {
          this.active = undefined;
        }
      });
    this.tail = work;
    // A queued call can be cancelled immediately; the serialized callback still checks
    // its signal when reached and therefore cannot perform a delayed action.
    return new Promise((resolve, reject) => {
      const abort = () =>
        reject(context.signal.reason ?? new Error("Cancelled"));
      context.signal.addEventListener("abort", abort, { once: true });
      if (context.signal.aborted) abort();
      work
        .then(resolve, reject)
        .finally(() => context.signal.removeEventListener("abort", abort));
    });
  }
  private record(operation: string, status: string) {
    this.history.push({ operation, status, at: Date.now() });
    this.history = this.history.slice(-50);
    this.host.invalidateUi?.();
  }
}
