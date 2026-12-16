import { remoteTransport } from "@yomni/plugin-sdk/workspace-transport";
import { AsyncResource } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import {
  PROCESS_COMMAND_DEFINITIONS,
  PROCESS_PERMISSION_DEFINITIONS,
  type PluginCommandExecution,
  type BrowserLoopbackTarget,
  type ProcessSnapshot,
  type ProcessReadResult,
  type ToolContext,
  type PluginTerminalPort,
} from "@yomni/contracts";
import type { PluginRuntime } from "@yomni/plugin-host";
import type { ResourceProcessEntry } from "@yomni/contracts/resource-usage";
import { basename } from "node:path";
import { realpath, stat } from "@yomni/plugin-sdk/workspace-fs";
import {
  relative,
  isAbsolute,
  isRemotePath,
  resolve,
} from "@yomni/plugin-sdk/workspace-path";
import {
  startProcess,
  ProcessInputClosedError,
  type ProcessHandle,
  type ProcessEvents,
  type ProcessStart,
} from "./process-adapter";
import { reconnectPty } from "./pty-host";
import { retentionError, type PtyRetention, type SavedPty } from "./pty-retention";

interface Resource {
  id: string;
  owner: string;
  callers: readonly string[];
  context: ToolContext;
  scope: "session" | "project";
  lifetime: AbortSignal;
  mode: "pipe" | "pty";
  cwd: string;
  executable: string;
  status: ProcessSnapshot["status"];
  handle?: ProcessHandle;
  outputPauses?: number;
  terminalKey?: string;
  saved?: SavedPty | undefined;
  reconnected?: boolean;
  changingRetention?: boolean;
  chunks: { stream: "stdout" | "stderr" | "pty"; data: string }[];
  base: number;
  end: number;
  exit?: ProcessSnapshot["exit"];
  finishedAt?: number;
  listeners: Set<() => void>;
  streams: Set<{
    output(data: string, offset: number): void;
    exit(code: number): void;
  }>;
  cleanup(): void;
  operationCleanup?: () => void;
}
/** A resource ledger, not a second task scheduler or command dispatcher. */
export class ProcessCommandService {
  private readonly resources = new Map<string, Resource>();
  private readonly bindingValid: (context: ToolContext) => Promise<boolean>;
  constructor(
    private readonly runtime: PluginRuntime,
    private readonly accountSignal: () => AbortSignal,
    private readonly start = startProcess,
    bindingValid: (
      context: ToolContext,
    ) => Promise<boolean> = async () => true,
    private readonly conversationRoots?: (context: ToolContext, callers: readonly string[]) => Promise<readonly string[]>,
    private readonly retention?: PtyRetention,
    private readonly diagnostics?: Pick<import("../infrastructure/diagnostic-log").DiagnosticLog, "failure" | "record">,
  ) {
    // Resolving the host's workspace binding may require an SSH metadata read.
    // Only this verifier runs in the host's creation context.
    this.bindingValid = AsyncResource.bind(bindingValid);
  }
  register(): void {
    this.runtime.permissions.define(
      "yomni.process",
      PROCESS_PERMISSION_DEFINITIONS,
    );
    this.runtime.commands.register(
      "yomni.process",
      PROCESS_COMMAND_DEFINITIONS.map((definition) => ({
        ...definition,
        run: (input, execution) =>
          this.execute(
            definition.id,
            input as Record<string, unknown>,
            execution,
          ).catch((error) => {
            const operation = definition.id === "yomni.process.release-retained" ? "terminal.retention.release"
              : definition.id === "yomni.process.retain" ? "terminal.retention.change"
              : definition.id === "yomni.process.reconnect" ? "terminal.reconnect"
              : definition.id === "yomni.process.start" && (input as ProcessStart).mode === "pty"
                ? "terminal.start"
                : undefined;
            if (operation && !execution.context.signal.aborted)
              void this.diagnostics?.failure(execution.callers?.at(-1) ?? "desktop", operation, error, execution.context.sessionId);
            throw error;
          }),
      })),
      new AbortController().signal,
      true,
    );
  }
  private terminalEvent(item: Resource, action: string) {
    if (item.terminalKey)
      void this.diagnostics?.record(item.owner, { operation: "terminal." + action, level: "info" }, item.context.sessionId);
  }
  private notify(item: Resource): void {
    for (const listener of [...item.listeners]) listener();
  }
  private endStreams(item: Resource, code: number): void {
    // A subscriber can synchronously close its panel from the exit callback.
    const streams = [...item.streams];
    item.streams.clear();
    for (const stream of streams) {
      try {
        stream.exit(code);
      } catch {
        console.warn("[ProcessCommandService] PTY exit listener failed", item.id);
      }
    }
  }
  private snapshot(item: Resource): ProcessSnapshot {
    return {
      processId: item.id,
      mode: item.mode,
      status: item.status,
      pid: item.handle?.pid,
      cwd: item.cwd,
      binding: {
        projectId: item.context.projectId,
        ...(item.scope === "session"
          ? { sessionId: item.context.sessionId }
          : {}),
      },
      baseCursor: item.base,
      nextCursor: item.end,
      ...(item.terminalKey && item.handle?.initialSize ? {
        terminal: {
          retained: !!item.saved,
          reconnected: !!item.reconnected,
          executable: item.executable,
          ...item.handle.initialSize,
        },
      } : {}),
      ...(item.exit ? { exit: item.exit } : {}),
    };
  }
  private assert(
    item: Resource,
    context: ToolContext,
    callers: readonly string[],
  ): void {
    context.signal.throwIfAborted();
    item.lifetime.throwIfAborted();
    if (
      this.resources.get(item.id) !== item ||
      item.owner !== callers.at(-1) ||
      callers.some((owner) => !item.callers.includes(owner)) ||
      item.context.projectId !== context.projectId ||
      item.context.workspacePath !== context.workspacePath ||
      (item.scope === "session" && item.context.sessionId !== context.sessionId)
    )
      throw new Error("Process unavailable");
  }
  private stop(item: Resource, reason: string): void {
    if (item.status !== "running") return;
    this.forget(item);
    item.status = "stopping";
    item.exit = { code: null, reason };
    if (item.outputPauses) {
      item.outputPauses = 0;
      try {
        item.handle?.setOutputPaused?.(false);
      } catch {
        console.warn("[ProcessCommandService] PTY drain failed", item.id);
      }
    }
    try {
      item.handle?.stop();
    } catch (error) {
      console.error("[ProcessCommandService] stop failed", item.id, error);
    } finally {
      this.notify(item);
    }
  }
  private revoke(item: Resource, cause = "scope"): void {
    if (this.resources.get(item.id) !== item) return;
    if (item.saved) this.terminalEvent(item, "release." + cause);
    this.resources.delete(item.id);
    try {
      this.stop(item, "revoked");
    } finally {
      item.cleanup();
      this.notify(item);
      this.endStreams(item, -1);
    }
  }
  private forget(item: Resource) {
    if (!item.saved) return;
    const saved = item.saved;
    item.saved = undefined;
    void this.retention?.forget(saved).catch(() =>
      console.warn("[ProcessCommandService] Retained PTY cleanup failed", item.id),
    );
  }
  private detach(item: Resource) {
    if (this.resources.get(item.id) !== item) return;
    this.terminalEvent(item, "detach");
    this.resources.delete(item.id);
    item.cleanup();
    item.handle?.detach?.();
    this.notify(item);
    // A detached shell has not exited. Its panel checkpoint remains live.
    item.streams.clear();
  }
  /** Must run before disposing panels and plugin generations on application quit. */
  prepareForQuit() {
    for (const item of [...this.resources.values()]) {
      if (!item.saved || item.status !== "running" || item.lifetime.aborted) continue;
      if (item.changingRetention || !item.handle?.detach) this.revoke(item);
      else this.detach(item);
    }
    this.retention?.close();
  }
  private async retain(item: Resource, enabled: boolean, execution: PluginCommandExecution) {
    const { context, callers = [] } = execution;
    if (!this.retention || !item.terminalKey || !item.handle?.setRetention ||
        item.status !== "running" || item.changingRetention)
      throw new Error("Terminal retention unavailable");
    if (enabled === !!item.saved) return this.snapshot(item);
    item.changingRetention = true;
    try {
      if (enabled) {
        const saved = await this.retention.save(
          item.terminalKey, item.cwd, item.executable, item.handle,
          { owner: item.owner, projectId: context.projectId, sessionId: context.sessionId },
        );
        try {
          this.assert(item, context, callers);
          if (!(await this.bindingValid(context)))
            throw retentionError("PTY_WORKSPACE", "Terminal workspace binding changed");
          this.assert(item, context, callers);
          // An exit while the binding was checked cannot see a pending record.
          if (item.status !== "running")
            throw retentionError("PTY_ENDED", "Terminal ended while enabling retention");
          this.retention.track(saved, () => this.revoke(item, "account"));
          item.saved = saved;
          this.terminalEvent(item, "retention.enabled");
        } catch (error) {
          await item.handle.setRetention(null).catch(() => {});
          await this.retention.forget(saved);
          throw error;
        }
      } else if (item.saved) {
        await item.handle.setRetention(null);
        // The helper has closed the reconnect endpoint. A storage failure
        // cannot make the process retainable again.
        const saved = item.saved;
        item.saved = undefined;
        await this.retention.forget(saved).catch((error) => {
          void this.diagnostics?.failure(item.owner, "terminal.retention.forget", error);
        });
        this.terminalEvent(item, "retention.disabled");
      }
      this.assert(item, context, callers);
      return this.snapshot(item);
    } finally {
      item.changingRetention = false;
    }
  }
  private prune(): void {
    const completed = [...this.resources.values()]
      .filter((r) => r.status === "exited")
      .sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0));
    const counts = new Map<string, number>();
    for (const item of completed) {
      const count = (counts.get(item.owner) ?? 0) + 1;
      counts.set(item.owner, count);
      if (count > 100 || Date.now() - (item.finishedAt ?? 0) > 1800000) {
        item.cleanup();
        this.resources.delete(item.id);
      }
    }
  }
  private async create(
    input: ProcessStart,
    execution: PluginCommandExecution,
    reconnectOnly = false,
  ): Promise<ProcessSnapshot> {
    const context = execution.context,
      callers = execution.callers ?? [],
      owner = callers.at(-1);
    if (
      !owner ||
      !context.workspacePath ||
      (!context.projectId && !context.sessionId)
    )
      throw new Error("Process requires a bound workspace");
    const scope = input.scope ?? (context.sessionId ? "session" : "project");
    if (scope === "project" && !context.projectId)
      throw new Error("Project-scoped process requires a bound project");
    if (scope === "session" && !context.sessionId)
      throw new Error("Process requires a bound session");
    if (!(await this.bindingValid(context))) {
      if (reconnectOnly) throw retentionError("PTY_WORKSPACE", "Terminal workspace binding changed");
      throw new Error("Process workspace binding changed");
    }
    const lifetime = AbortSignal.any([
      ...(input.lifetime === "request" ? [context.signal] : []),
      this.accountSignal(),
      this.runtime.executionSignal(
        input.scope === "project"
          ? {
              ...(context.projectId ? { projectId: context.projectId } : {}),
              workspacePath: context.workspacePath,
            }
          : context,
      ),
      ...[...new Set(callers)].map((id) => this.runtime.lifetime(id).signal),
    ]);
    context.signal.throwIfAborted();
    lifetime.throwIfAborted();
    if (input.terminalKey && (
      scope !== "session" || input.mode !== "pty" || input.lifetime === "request" ||
      input.timeoutMs || isRemotePath(context.workspacePath) || isRemotePath(input.cwd)
    )) throw new Error("Only local session terminals can be retained");
    const terminalKey = input.terminalKey && this.retention?.key({
      owner, projectId: context.projectId, sessionId: context.sessionId,
      workspacePath: context.workspacePath, terminalKey: input.terminalKey,
    });
    const saved = terminalKey ? await this.retention!.find(terminalKey) : undefined;
    if (reconnectOnly && !saved)
      throw retentionError("PTY_ENDED", "Retained terminal unavailable");
    if (saved) input = { ...input, cwd: saved.cwd, executable: saved.executable };
    let cwd: string;
    if (isRemotePath(context.workspacePath)) {
      const transport = remoteTransport();
      if (!transport.directory)
        throw new Error(
          "Update the SSH workspace provider before opening a remote process",
        );
      cwd = await transport.directory(context.workspacePath, input.cwd);
    } else {
      const root = await realpath(context.workspacePath);
      cwd = await realpath(
        isAbsolute(input.cwd) || isRemotePath(input.cwd)
          ? input.cwd
          : resolve(root, input.cwd),
      );
      const containsCwd = (candidate:string) => {
        if (isRemotePath(candidate) !== isRemotePath(cwd)) return false;
        const delta=relative(candidate,cwd);
        return !isAbsolute(delta) && delta!==".." && !/^\.\.[/\\]/.test(delta);
      };
      const allowed = containsCwd(root) || (scope === "session" && (await this.conversationRoots?.(context,callers))?.some(containsCwd));
      if (!allowed || !(await stat(cwd)).isDirectory())
        throw new Error(
          "Process execution outside the bound workspace is not authorized",
        );
    }
    context.signal.throwIfAborted();
    lifetime.throwIfAborted();
    this.prune();
    const active = [...this.resources.values()].filter(
      (r) => r.status !== "exited",
    );
    if (terminalKey && active.some((item) => item.terminalKey === terminalKey))
      throw retentionError("PTY_IN_USE", "Terminal is already connected");
    if (
      active.length >= 128 ||
      active.filter((r) => r.owner === owner).length >= 32
    )
      throw new Error("Process capacity exceeded");
    const item: Resource = {
      id: randomUUID(),
      owner,
      callers: [...callers],
      context: { ...context },
      scope,
      lifetime,
      mode: input.mode,
      cwd,
      executable: input.executable,
      status: "running",
      ...(terminalKey ? { terminalKey } : {}),
      chunks: [],
      base: 0,
      end: 0,
      listeners: new Set(),
      streams: new Set(),
      cleanup: () => {},
    };
    // Reserve before awaiting an asynchronous SSH start; late handles are rolled back.
    this.resources.set(item.id, item);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const revoked = () => this.revoke(item);
    const abandoned = () => saved ? this.detach(item) : this.revoke(item);
    lifetime.addEventListener("abort", revoked, { once: true });
    context.signal.addEventListener("abort", abandoned, { once: true });
    item.cleanup = () => {
      clearTimeout(timeout);
      lifetime.removeEventListener("abort", revoked);
      context.signal.removeEventListener("abort", abandoned);
      item.operationCleanup?.();
    };
    execution.onResult?.((accepted) => {
      if (accepted) context.signal.removeEventListener("abort", abandoned);
      else abandoned();
    });
    const launchedAt = performance.now();
    const tracePty = item.mode === "pty" && item.scope === "session" && this.diagnostics;
    const milestone = (stage: "started" | "output" | "exit", exitCode?: number) => {
      if (tracePty) void tracePty.record(item.owner, {
        operation: "terminal.pty." + stage,
        level: "info",
        durationMs: Math.round(performance.now() - launchedAt),
        ...(exitCode !== undefined ? { exitCode } : {}),
      }, context.sessionId);
    };
    let firstOutput = !!tracePty;
    try {
      const events: ProcessEvents = {
          replayFrom: (offset) => {
            if (!item.chunks.length) item.base = item.end = offset;
          },
          output: (stream, data) => {
            if (this.resources.get(item.id) !== item || lifetime.aborted || item.status === "exited")
              return;
            if (firstOutput && data) {
              firstOutput = false;
              milestone("output");
            }
            const offset = item.end;
            item.end += data.length;
            item.chunks.push({ stream, data });
            const excess =
              item.end -
              item.base -
              (input.maxBufferChars ?? (item.mode === "pty" ? 1000000 : 65536));
            let remove = Math.max(0, excess);
            while (remove > 0 && item.chunks.length) {
              const chunk = item.chunks[0]!,
                count = Math.min(remove, chunk.data.length);
              chunk.data = chunk.data.slice(count);
              item.base += count;
              remove -= count;
              if (!chunk.data) item.chunks.shift();
            }
            for (const listener of [...item.streams]) {
              if (!item.streams.has(listener)) continue;
              try {
                listener.output(data, offset);
              } catch {
                item.streams.delete(listener);
                console.warn("[ProcessCommandService] PTY output listener failed", item.id);
              }
            }
            this.notify(item);
          },
          exit: (code, signal) => {
            if (this.resources.get(item.id) !== item || item.status === "exited") return;
            item.status = "exited";
            milestone("exit", code ?? undefined);
            if (item.saved) this.terminalEvent(item, "exit");
            this.forget(item);
            item.finishedAt = Date.now();
            clearTimeout(timeout);
            item.operationCleanup?.();
            item.exit = { ...item.exit, code, ...(signal ? { signal } : {}) };
            this.endStreams(item, code ?? -1);
            this.notify(item);
          },
      };
      item.handle = saved
        ? await reconnectPty(saved.ticket, events).catch((cause) => {
            const code = (cause as NodeJS.ErrnoException).code;
            if (code === "ENOENT" || code === "ECONNREFUSED")
              throw retentionError("PTY_ENDED", "Retained terminal ended", cause);
            if (code === "EBUSY")
              throw retentionError("PTY_IN_USE", "Terminal is already connected", cause);
            throw retentionError("PTY_CONNECTION", "Retained terminal connection failed", cause);
          })
        : await this.start({ ...input, cwd }, events);
      milestone("started");
      context.signal.throwIfAborted();
      lifetime.throwIfAborted();
      if (!(await this.bindingValid(context)))
        throw new Error("Process workspace binding changed");
      context.signal.throwIfAborted();
      lifetime.throwIfAborted();
      if (this.resources.get(item.id) !== item)
        throw new Error("Process creation revoked");
      if (saved) {
        if (item.status !== "running")
          throw retentionError("PTY_ENDED", "Terminal ended while reconnecting");
        this.retention!.track(saved, () => this.revoke(item, "account"));
        item.saved = saved;
        item.reconnected = true;
        this.terminalEvent(item, "reconnected");
      }
      if (!execution.onResult)
        context.signal.removeEventListener("abort", abandoned);
      if (input.timeoutMs && item.status === "running") {
        timeout = setTimeout(() => this.stop(item, "timeout"), input.timeoutMs);
        timeout.unref();
      }
      return this.snapshot(item);
    } catch (error) {
      try {
        if (saved && context.signal.aborted && !lifetime.aborted) item.handle?.detach?.();
        else {
          item.handle?.stop();
          if (saved && (item.handle || (error as NodeJS.ErrnoException).code === "PTY_ENDED"))
            await this.retention?.forget(saved);
        }
      } finally {
        item.status = "stopping";
        this.resources.delete(item.id);
        item.cleanup();
      }
      throw error;
    }
  }
  private async execute(
    id: string,
    input: Record<string, unknown>,
    execution: PluginCommandExecution,
  ): Promise<unknown> {
    if (id === "yomni.process.start")
      return this.create(input as unknown as ProcessStart, execution);
    if (id === "yomni.process.reconnect")
      return this.create({
        mode: "pty", scope: "session", terminalKey: String(input.terminalKey),
        executable: "", cwd: ".",
      }, execution, true);
    const callers = execution.callers ?? [],
      context = execution.context;
    if (!callers.length)
      throw new Error("Process command requires a host-bound caller");
    context.signal.throwIfAborted();
    this.prune();
    if (id === "yomni.process.release-retained") {
      // A deleted conversation no longer resolves a workspace. This operation
      // can only close the caller's own retained PTYs in its current scope.
      if (!context.sessionId) throw new Error("A bound conversation is required");
      return this.retention?.releaseSession({
        owner: callers.at(-1)!, projectId: context.projectId, sessionId: context.sessionId,
      });
    }
    if (!(await this.bindingValid(context)))
      throw new Error("Process workspace binding changed");
    context.signal.throwIfAborted();
    if (id === "yomni.process.list")
      return [...this.resources.values()]
        .filter((item) => {
          try {
            this.assert(item, context, callers);
            return true;
          } catch {
            return false;
          }
        })
        .map((item) => this.snapshot(item));
    const item = this.resources.get(String(input.processId));
    if (!item) throw new Error("Process unavailable");
    this.assert(item, context, callers);
    if (id === "yomni.process.retain") return this.retain(item, input.enabled === true, execution);
    if (id === "yomni.process.release") {
      this.revoke(item);
      return { released: true };
    }
    if (id === "yomni.process.read") {
      const cursor = Number(input.cursor ?? 0),
        max = Number(input.maxChars ?? 32768);
      if (cursor >= item.end && item.status !== "exited" && input.waitMs)
        await new Promise<void>((resolveWait, reject) => {
          const signal = AbortSignal.any([context.signal, item.lifetime]);
          const done = () => {
            clearTimeout(timer);
            item.listeners.delete(wake);
            signal.removeEventListener("abort", abort);
          };
          const wake = () => {
            done();
            resolveWait();
          };
          const abort = () => {
            done();
            reject(signal.reason);
          };
          const timer = setTimeout(wake, Number(input.waitMs));
          item.listeners.add(wake);
          signal.addEventListener("abort", abort, { once: true });
          if (signal.aborted) abort();
        });
      this.assert(item, context, callers);
      if (!(await this.bindingValid(context))) {
        this.revoke(item);
        throw new Error("Process workspace binding changed");
      }
      this.assert(item, context, callers);
      let skip = Math.max(0, cursor - item.base),
        remaining = max;
      const chunks: ProcessReadResult["chunks"] = [];
      for (const chunk of item.chunks) {
        if (skip >= chunk.data.length) {
          skip -= chunk.data.length;
          continue;
        }
        const data = chunk.data.slice(skip, skip + remaining);
        skip = 0;
        remaining -= data.length;
        if (data) chunks.push({ stream: chunk.stream, data });
        if (!remaining) break;
      }
      const nextCursor = Math.max(cursor, item.base) + max - remaining;
      return {
        ...this.snapshot(item),
        nextCursor,
        lostOutput: cursor < item.base,
        chunks,
        hasMore: nextCursor < item.end,
      } satisfies ProcessReadResult;
    }
    if (id === "yomni.process.stop") {
      this.stop(item, execution.originRequest?.toolCallId ? "agent" : "user");
      return this.snapshot(item);
    }
    if (id === "yomni.process.send-input") {
      if (item.mode !== "pipe")
        throw new Error("Only pipe processes support complete input");
      if (item.status !== "running") return { accepted: false };
      if (!item.handle?.sendInput) throw new Error("Process input unavailable");
      const interrupted = new AbortController();
      const changed = () => {
        if (item.status !== "running")
          interrupted.abort(new Error("Process stopped during input delivery"));
      };
      item.listeners.add(changed);
      try {
        await item.handle.sendInput(
          String(input.data),
          AbortSignal.any([context.signal, item.lifetime, interrupted.signal]),
        );
      } catch (error) {
        context.signal.throwIfAborted();
        item.lifetime.throwIfAborted();
        if (
          !interrupted.signal.aborted &&
          !(error instanceof ProcessInputClosedError)
        )
          throw error;
        // An early exit may deliberately ignore stdin; callers inspect the actual exit.
        return { accepted: false };
      } finally {
        item.listeners.delete(changed);
      }
      this.assert(item, context, callers);
      if (!(await this.bindingValid(context))) {
        this.revoke(item);
        throw new Error("Process workspace binding changed");
      }
      this.assert(item, context, callers);
      return { accepted: true };
    }
    if (id === "yomni.process.close-stdin") {
      if (item.mode !== "pipe")
        throw new Error("Only pipe processes support closing stdin");
      if (item.status === "exited") return { closed: true };
      if (!item.handle) throw new Error("Process input unavailable");
      item.handle.closeStdin?.();
      return { closed: true };
    }
    if (item.status !== "running" || !item.handle)
      throw new Error("Process has exited");
    if (id === "yomni.process.write") {
      item.handle.write(String(input.data));
      return { accepted: true };
    }
    item.handle.resize(Number(input.cols), Number(input.rows));
    return { cols: input.cols, rows: input.rows };
  }
  /** A browser action may only use the connection of the caller's live workspace PTY. */
  async forwardBrowserLoopback(
    processId: string,
    target: BrowserLoopbackTarget,
    execution: PluginCommandExecution,
    signal: AbortSignal,
  ): Promise<number> {
    const { context, callerPolicy, callers = [] } = execution;
    if (!callers.length || callerPolicy?.readOnly ||
      (callerPolicy?.permissionBudget && !callerPolicy.permissionBudget.includes("yomni.process.spawn")))
      throw new Error("Workspace browser access requires an interactive process");
    const item = this.resources.get(processId);
    if (!item || item.mode !== "pty" || !isRemotePath(item.cwd) || !item.handle?.forwardLoopback)
      throw new Error("Workspace terminal network unavailable");
    const lifecycle = AbortSignal.any([signal, context.signal, item.lifetime]);
    const assert = () => {
      lifecycle.throwIfAborted();
      this.assert(item, context, callers);
      if (item.status !== "running") throw new Error("Workspace terminal has exited");
    };
    assert();
    if (!(await this.bindingValid(context)))
      throw new Error("Process workspace binding changed");
    assert();
    const port = await item.handle.forwardLoopback(target, lifecycle);
    assert();
    return port;
  }

  /** Native PTY stream adapter. Cleanup remains valid after request cancellation/revocation. */
  port(
    owner: string,
    processId: string,
    context: ToolContext,
  ): PluginTerminalPort {
    const item = this.resources.get(processId);
    if (!item || item.mode !== "pty") throw new Error("PTY unavailable");
    const assert = () =>
      this.assert(item, { ...context, signal: item.lifetime }, [owner]);
    assert();
    const writable = () => {
      assert();
      const current = this.runtime.commands.currentContext();
      const authority = current && this.runtime.commands.authority(current);
      if (
        authority?.readOnly ||
        (authority?.permissionBudget &&
          !authority.permissionBudget.includes("yomni.process.spawn"))
      )
        throw new Error("Native process write exceeds command authority");
    };
    const active = () => {
      writable();
      if (item.status !== "running" || !item.handle)
        throw new Error("Process has exited");
      return item.handle;
    };
    return {
      snapshot: () => {
        assert();
        const frame = item.handle?.frame;
        return {
          id: item.id,
          shell: item.executable,
          cwd: item.cwd,
          ...(frame && frame.cursor >= item.base && frame.cursor <= item.end ? { frame } : {}),
          raw: item.chunks.map((c) => c.data).join(""),
          baseOffset: item.base,
          nextCursor: item.end,
          alive: item.status === "running",
          exitCode: item.exit?.code ?? null,
        };
      },
      processId: item.id,
      remoteConnection: () => {
        assert();
        return item.status === "running" ? item.handle?.remoteConnection?.() : undefined;
      },
      pauseOutput: () => {
        writable();
        const handle = item.handle;
        if (item.status !== "running" || !handle?.setOutputPaused) return;
        if (!item.outputPauses) handle.setOutputPaused(true);
        item.outputPauses = (item.outputPauses ?? 0) + 1;
        let held = true;
        return () => {
          if (!held) return;
          held = false;
          if (!item.outputPauses) return;
          item.outputPauses--;
          if (!item.outputPauses && item.status === "running") handle.setOutputPaused?.(false);
        };
      },
      write: (data) => active().write(data),
      resize: (cols, rows) => active().resize(cols, rows),
      clearScrollback: (through) => {
        writable();
        if (Number.isSafeInteger(through) && through >= item.base && through <= item.end)
          item.handle?.clearScrollback?.(through);
      },
      close: () => this.revoke(item, "panel"),
      subscribe: (output, exit) => {
        assert();
        if (item.status === "exited") return () => {};
        const listener = {
          output: (data: string, offset: number) =>
            output({ id: item.id, data, offset }),
          exit: (exitCode: number) => exit({ id: item.id, exitCode }),
        };
        item.streams.add(listener);
        return () => {
          item.streams.delete(listener);
        };
      },
    };
  }
  cleanupSession(owner: string, sessionId: string): void {
    for (const item of [...this.resources.values()])
      if (
        item.owner === owner &&
        item.scope === "session" &&
        item.context.sessionId === sessionId
      )
        this.revoke(item);
  }
  bindings() {
    return [...this.resources.values()].map((r) => ({
      id: r.id,
      ...r.context,
    }));
  }
  resourceInventory(): readonly ResourceProcessEntry[] {
    return [...this.resources.values()].flatMap((item) => {
      if (item.lifetime.aborted || item.status === "exited" || !item.handle)
        return [];
      const remote = isRemotePath(item.cwd);
      return [{
        id: item.id,
        kind: item.mode === "pty" ? "terminal" : "process",
        owner: item.owner,
        label: basename(item.executable),
        ...(item.context.projectId && item.context.projectId !== "independent"
          ? { projectId: item.context.projectId }
          : {}),
        ...(item.scope === "session" ? { sessionId: item.context.sessionId } : {}),
        ...(item.context.workspacePath ? { workspacePath: item.context.workspacePath } : {}),
        ...(remote ? { remote: true } : item.handle.pid ? { pid: item.handle.pid } : {}),
        hostOwned: true,
      }];
    });
  }
  owners() {
    return [...new Set([...this.resources.values()].map((r) => r.owner))];
  }
  bindOperation(id: string, signal: AbortSignal): void {
    const item = this.resources.get(id);
    if (!item || item.status === "exited") return;
    const cancelled = () => this.revoke(item);
    signal.addEventListener("abort", cancelled, { once: true });
    item.operationCleanup?.();
    item.operationCleanup = () =>
      signal.removeEventListener("abort", cancelled);
    if (signal.aborted) cancelled();
  }
  invalidate(id: string) {
    const item = this.resources.get(id);
    if (item) this.revoke(item);
  }
}
