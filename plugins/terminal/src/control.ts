import type { AgentPluginCapabilities } from "@yomni/plugin-sdk/agent";
import type { DesktopPluginCapabilities } from "@yomni/plugin-sdk/desktop";

import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import { access } from "@yomni/plugin-sdk/workspace-fs";
import { constants } from "node:fs";
import { basename } from "@yomni/plugin-sdk/workspace-path";
import { createHash, randomUUID } from "node:crypto";
import { MANAGED_TERMINAL_BUSY, terminalHandoffError } from "@yomni/contracts";
import type {
  ManagedTerminalAgentLaunch,
  ManagedTerminalFinishResult,
  TerminalAgentLaunch,
} from "@yomni/contracts";
import { createHostPty, type HostPty, type HostPtyLaunch } from "./host-pty";
import { notifyTerminalListeners } from "./terminal-listeners";
import type { PluginContext } from "@yomni/plugin-sdk";
import type { ToolContext } from "@yomni/plugin-sdk/agent";
import type {
  PluginTerminalPort,
  TerminalOutputEvent,
  TerminalExitEvent,
} from "@yomni/plugin-sdk/desktop";
import {
  powerShellTerminalDirectory,
  terminalConfiguration,
  workingDirectory,
} from "./shell";
import { detectTerminalOptions } from "./terminal-detection";
import { advanceTerminalEscapeBoundary } from "./terminal-partial-escape-tail";
import { TerminalReplayBuffer } from "./terminal-replay-buffer";
import { wslTerminalLaunch, type WslTerminalLocation } from "./wsl-terminal-path";
import { prepareQuickCommandShell, waitForQuickCommandShell, type QuickCommandShell } from "./quick-command-shell";
import { quickCommandInput, type QuickCommand } from "../shared/quick-commands";
import { terminalReferenceTabId } from "../shared/terminal-reference";

const PANEL_ID = "yomni.terminal.panel";
import { resolveTerminalKeys } from "./terminal-keys";

type DomainPluginContext = PluginContext &
  AgentPluginCapabilities &
  DesktopPluginCapabilities;

interface ControlledTerminal {
  id: string;
  ownerSession: string;
  root: string;
  cleanup: () => void;
  stopObserving?: () => void;
  panelResource?: string;
  retained?: boolean;
  restartLaunch?: Omit<HostPtyLaunch, "cols" | "rows">;
  requestFinish?: ManagedTerminalAgentLaunch["requestFinish"];
  finishing?: boolean;
  checkingFinish?: boolean;
  releaseProgram?: (() => Promise<void>) | undefined;
  projectId: string | undefined;
  process: HostPty;
  title: string;
  panelTitle?: string;
  shell: string;
  shiftEnter?: "escape-return" | "csi-u";
  cwd: string;
  wslLocation?: WslTerminalLocation;
  cols: number;
  rows: number;
  output: TerminalReplayBuffer;
  scrollbackClears?: number[];
  outputEscape: string;
  revision: number;
  delivered: number;
  updatedAt: number;
  alive: boolean;
  exitCode: number | null;
  invalidationTimer?: ReturnType<typeof setTimeout>;
  listeners: Set<{
    output: (event: TerminalOutputEvent) => void;
    exit: (event: TerminalExitEvent) => void;
  }>;
}

export interface OpenTerminalInput {
  cwd?: string;
  shellPath?: string;
  wsl?: Pick<WslTerminalLocation, "distribution" | "user">;
  cols?: number;
  rows?: number;
}

export type TerminalProgram = TerminalAgentLaunch | ManagedTerminalAgentLaunch;
type TerminalLaunch = TerminalProgram | QuickCommandShell;

function stripAnsi(value: string): string {
  return value
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1bP[\s\S]*?\x1b\\/g, "")
    .replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|[@-_])/g, "")
    .replace(/\r(?!\n)/g, "");
}

export class TerminalControl {
  private sessions = new Map<string, ControlledTerminal>();
  private focused = new Map<string, string>();
  private readonly scopes = new Map<string, AbortController>();
  private readonly restarting = new Set<string>();
  constructor(private host: DomainPluginContext) {
    host.signal.addEventListener("abort", () => this.dispose(), { once: true });
  }
  private scope(context: {
    readonly sessionId: string;
    readonly projectId?: string;
  }) {
    return `${context.sessionId}:${context.projectId ?? ""}`;
  }
  private owned(context: ToolContext, requested?: string): ControlledTerminal {
    context.signal.throwIfAborted();
    this.host.signal.throwIfAborted();
    const id =
      !requested || requested === "current"
        ? this.focused.get(this.scope(context))
        : requested;
    const terminal = id ? this.sessions.get(id) : undefined;
    if (
      !terminal ||
      terminal.ownerSession !== context.sessionId ||
      terminal.projectId !== context.projectId ||
      terminal.root !== context.workspacePath
    )
      throw new Error("Terminal tab unavailable; call terminal_open first");
    return terminal;
  }
  private metadata(item: ControlledTerminal, context: ToolContext) {
    return {
      tabId: item.id,
      pid: item.process.pid,
      title: item.title,
      ...(item.panelTitle ? { panelTitle: item.panelTitle } : {}),
      cwd: item.cwd,
      root: item.root,
      projectId: item.projectId,
      sessionId: item.ownerSession,
      shellPath: item.shell,
      shiftEnter: item.shiftEnter,
      cols: item.cols,
      rows: item.rows,
      active: this.focused.get(this.scope(context)) === item.id,
      alive: item.alive,
      exitCode: item.exitCode,
      restartable: !!item.restartLaunch,
      ...(item.retained !== undefined ? { retained: item.retained } : {}),
    };
  }
  private async shell(input: OpenTerminalInput, context: ToolContext) {
    if (isRemotePath(context.workspacePath))
      return { shell: "/bin/sh", config: terminalConfiguration(undefined) };
    const config = terminalConfiguration(
      (await this.host.config?.read())?.values,
    );
    let shell = input.shellPath?.trim() || config.integratedShell;
    if (!shell || shell === "auto")
      shell = (await detectTerminalOptions())[0]?.path ?? "";
    if (!shell) throw terminalHandoffError("TERMINAL_EXECUTABLE", "No terminal shell was detected");
    if (shell.includes("/") || shell.includes("\\")) {
      try {
        await access(shell, constants.X_OK);
      } catch (cause) {
        if (["ENOENT", "ENOTDIR"].includes((cause as NodeJS.ErrnoException).code ?? ""))
          throw terminalHandoffError("TERMINAL_EXECUTABLE", "The configured shell is unavailable.", cause);
        throw cause;
      }
    }
    return { shell, config };
  }
  private async shellProgram(
    input: OpenTerminalInput,
    context: ToolContext,
    cwd: string,
  ): Promise<TerminalProgram> {
    const { shell, config } = await this.shell(input, context);
    return this.shellCommand(shell, cwd, input, config);
  }
  private shellCommand(
    shell: string, cwd: string, input: OpenTerminalInput = {}, config = terminalConfiguration(undefined),
  ) {
    const name = basename(shell);
    const lowerName = name.toLowerCase();
    const isWsl = lowerName === "wsl.exe" || lowerName === "wsl";
    const isPowerShell = /^(?:powershell|pwsh)(?:\.exe)?$/.test(lowerName);
    const args = isWsl
      ? [
          ...(input.wsl?.distribution || config.wslDistribution
            ? ["--distribution", input.wsl?.distribution ?? config.wslDistribution]
            : []),
          ...(input.wsl?.user ? ["--user", input.wsl.user] : []),
          "--cd",
          cwd,
        ]
      : isPowerShell
        ? [
            "-NoExit",
            "-EncodedCommand",
            Buffer.from(
              powerShellTerminalDirectory(process.platform === "win32" && !isRemotePath(cwd)),
              "utf16le",
            ).toString("base64"),
          ]
        : process.platform === "win32"
          ? lowerName.includes("bash")
            ? ["--login"]
            : []
          : ["-l"];
    return { name, executable: shell, args };
  }
  async open(
    input: OpenTerminalInput,
    context: ToolContext,
    show = true,
    panelResource?: string,
    program?: TerminalLaunch,
    reconnect?: { tabId: string },
  ) {
    const managed = program && "release" in program ? program : undefined;
    let released: Promise<void> | undefined;
    const release = () =>
      (released ??= Promise.resolve()
        .then(() => managed?.release()));
    const releaseInBackground = () => release().catch(
      (error) => console.warn("Terminal model lease cleanup failed", error),
    );
    try {
      return await this.startTerminal(input, context, show, panelResource, program, managed, release, releaseInBackground, reconnect);
    } catch (error) {
      await releaseInBackground();
      throw error;
    }
  }
  private async startTerminal(
    input: OpenTerminalInput,
    context: ToolContext,
    show: boolean,
    panelResource: string | undefined,
    program: TerminalLaunch | undefined,
    managed: ManagedTerminalAgentLaunch | undefined,
    release: () => Promise<void>,
    releaseInBackground: () => Promise<void>,
    reconnect?: { tabId: string },
  ) {
    context.signal.throwIfAborted();
    this.host.signal.throwIfAborted();
    const scope = this.scope(context);
    if (!this.scopes.has(scope)) this.scopes.set(scope, new AbortController());
    const resourceSignal = AbortSignal.any([
      this.host.signal,
      this.scopes.get(scope)!.signal,
    ]);
    const check = () => {
      context.signal.throwIfAborted();
      resourceSignal.throwIfAborted();
      this.host.signal.throwIfAborted();
    };
    if (!context.workspacePath)
      throw terminalHandoffError("TERMINAL_WORKSPACE", "Terminal requires a project workspace");
    const scoped = [...this.sessions.values()].filter(
      (item) =>
        item.ownerSession === context.sessionId &&
        item.projectId === context.projectId,
    );
    if (scoped.length >= 8)
      throw terminalHandoffError("TERMINAL_LIMIT", "At most 8 terminal tabs may be open");
    const cwd = reconnect ? context.workspacePath :
      program?.cwd ?? await workingDirectory(context.workspacePath, input.cwd || ".");
    const launch = reconnect ? undefined : program ?? await this.shellProgram(input, context, cwd);
    const agent = program && !("readyMarker" in program) ? program : undefined;
    const wsl = launch && process.platform === "win32" && !isRemotePath(cwd)
      ? await wslTerminalLaunch(launch.executable, launch.args, cwd, AbortSignal.any([context.signal, resourceSignal]))
      : undefined;
    const cols = Math.max(2, Math.min(500, Math.floor(input.cols ?? 100)));
    const rows = Math.max(1, Math.min(300, Math.floor(input.rows ?? 30)));
    check();
    managed?.signal.throwIfAborted();
    const id = reconnect?.tabId || randomUUID();
    const eligible = !program && !wsl && !isRemotePath(cwd);
    if (reconnect && (!eligible || this.sessions.has(id)))
      throw new Error("Terminal cannot be reconnected");
    const terminalKey = eligible ? createHash("sha256")
      .update(panelResource ?? JSON.stringify({ tabId: id })).digest("hex") : undefined;
    const launchInput = launch ? {
      executable: launch.executable,
      args: [...(wsl?.args ?? launch.args)],
      ...(launch.env ? { env: launch.env } : {}),
      cwd,
      ...(terminalKey ? { terminalKey, waitForSize: true } : {}),
    } : undefined;
    const processHandle = await createHostPty(this.host, context,
      launchInput ? { ...launchInput, cols, rows } : { reconnect: terminalKey! });
    try {
      check();
      managed?.signal.throwIfAborted();
      if (this.sessions.has(id) || (reconnect && !processHandle.terminal?.reconnected))
        throw new Error("Terminal could not reconnect");
      if (
        [...this.sessions.values()].filter(
          (item) =>
            item.ownerSession === context.sessionId &&
            item.projectId === context.projectId,
        ).length >= 8
      )
        throw terminalHandoffError("TERMINAL_LIMIT", "At most 8 terminal tabs may be open");
    } catch (error) {
      try {
        processHandle.kill();
      } catch {}
      throw error;
    }
    const restored = processHandle.terminal?.reconnected ? processHandle.terminal : undefined;
    const activeShell = restored?.executable ?? launch!.executable;
    const activeCwd = restored ? processHandle.cwd : cwd;
    const restartLaunch = restored ? {
      executable: activeShell, args: this.shellCommand(activeShell, activeCwd).args,
      cwd: activeCwd, terminalKey: terminalKey!,
      waitForSize: true,
    } : launchInput;
    const item: ControlledTerminal = {
      id,
      ownerSession: context.sessionId,
      root: context.workspacePath,
      cleanup: () => {},
      panelResource,
      ...(eligible && processHandle.terminal ? { retained: processHandle.terminal.retained } : {}),
      ...(restartLaunch && !program && !isRemotePath(cwd) && (!wsl || wsl.location.distribution)
        ? { restartLaunch }
        : {}),
      requestFinish: managed?.requestFinish,
      releaseProgram: managed ? release : undefined,
      projectId: context.projectId,
      process: processHandle,
      title: launch && !restored ? launch.name : basename(activeShell),
      ...(program && "readyMarker" in program ? { panelTitle: program.name } : {}),
      shell: activeShell,
      ...(agent ? { shiftEnter: agent.shiftEnter ?? "escape-return" } : {}),
      cwd: activeCwd,
      wslLocation: wsl?.location,
      cols: restored?.cols ?? cols,
      rows: restored?.rows ?? rows,
      output: new TerminalReplayBuffer(processHandle.baseCursor),
      outputEscape: "",
      revision: 0,
      delivered: 0,
      updatedAt: Date.now(),
      alive: true,
      exitCode: null,
      listeners: new Set(),
    };
    const stop = () => this.kill(item);
    const finishModel = () => {
      managed?.signal.removeEventListener("abort", stop);
      if (managed) void releaseInBackground();
    };
    resourceSignal.addEventListener("abort", stop, { once: true });
    managed?.signal.addEventListener("abort", stop, { once: true });
    item.cleanup = () => {
      resourceSignal.removeEventListener("abort", stop);
      finishModel();
    };
    this.sessions.set(item.id, item);
    this.focused.set(this.scope(context), item.id);
    this.observeProcess(item, finishModel);
    try {
      if (show) await this.show(item, context);
      check();
    } catch (error) {
      this.kill(item);
      throw error;
    }
    if (agent?.onStarted)
      void Promise.resolve().then(() => agent.onStarted!()).catch((error) => {
        console.warn("Could not record the conversation's terminal agent", error);
      });
    return this.metadata(item, context);
  }
  private observeProcess(item: ControlledTerminal, finishModel?: () => void) {
    const processHandle = item.process;
    const current = () => this.sessions.get(item.id) === item && item.process === processHandle;
    const outputSubscription = processHandle.onData((data) => {
      if (!current() || !item.alive) return;
      const offset = item.output.nextCursor;
      const midEscape = item.outputEscape !== "";
      item.outputEscape = advanceTerminalEscapeBoundary(item.outputEscape, data);
      item.output.append(data);
      item.revision++;
      item.updatedAt = Date.now();
      notifyTerminalListeners(item.listeners, (listener) =>
        listener.output({
          id: item.id,
          data,
          offset,
          ...(midEscape ? { midEscape: true } : {}),
        }),
      );
      if (item.listeners.size) return;
      if (!item.invalidationTimer)
        item.invalidationTimer = setTimeout(() => {
          item.invalidationTimer = undefined;
          if (!this.host.signal.aborted)
            this.host.invalidateUi?.(item.ownerSession);
        }, 100);
      item.invalidationTimer.unref();
    });
    const exitSubscription = processHandle.onExit(({ exitCode }) => {
      if (!current() || !item.alive) return;
      if (item.invalidationTimer) clearTimeout(item.invalidationTimer);
      item.invalidationTimer = undefined;
      item.alive = false;
      if (item.retained !== undefined) item.retained = false;
      item.exitCode = exitCode;
      finishModel?.();
      item.revision++;
      item.updatedAt = Date.now();
      notifyTerminalListeners(new Set(item.listeners), (listener) =>
        listener.exit({ id: item.id, exitCode }),
      );
      this.host.invalidateUi?.(item.ownerSession);
    });
    item.stopObserving = () => {
      outputSubscription.dispose();
      exitSubscription.dispose();
    };
  }
  async retain(tabId: string, enabled: boolean, context: ToolContext) {
    const item = this.owned(context, tabId);
    if (!item.alive || item.retained === undefined || !this.host.command)
      throw new Error("Terminal retention unavailable");
    const process = item.process;
    const result = await this.host.command(context).execute("yomni.process.retain", {
      processId: process.processId, enabled,
    }) as import("@yomni/plugin-sdk/desktop").ProcessSnapshot;
    if (this.owned(context, tabId) !== item || item.process !== process ||
        !item.alive || result.terminal?.retained !== enabled)
      throw new Error("Terminal retention changed");
    item.retained = enabled;
    this.host.invalidateUi?.(item.ownerSession);
    return { retained: enabled };
  }
  async restart(input: { tabId: string }, context: ToolContext) {
    const item = this.owned(context, input.tabId);
    if (item.alive || !item.restartLaunch)
      throw new Error("Only an exited shell can be restarted");
    if (this.restarting.has(item.id))
      throw new Error("This terminal is already restarting");
    this.restarting.add(item.id);
    try {
      const replacement = await createHostPty(this.host, context, {
        ...item.restartLaunch,
        cols: item.cols,
        rows: item.rows,
      });
      try {
        if (this.owned(context, input.tabId) !== item)
          throw new Error("Terminal closed during restart");
      } catch (error) {
        try { replacement.kill(); } catch { /* The host may have already stopped it. */ }
        throw error;
      }
      const previous = item.process;
      item.stopObserving?.();
      clearTimeout(item.invalidationTimer);
      item.invalidationTimer = undefined;
      item.process = replacement;
      if (item.retained !== undefined) item.retained = !!replacement.terminal?.retained;
      item.shell = item.restartLaunch.executable;
      item.title = basename(item.shell);
      item.output = new TerminalReplayBuffer(item.output.nextCursor);
      item.outputEscape = "";
      item.scrollbackClears = undefined;
      item.delivered = item.output.baseOffset;
      item.alive = true;
      item.exitCode = null;
      item.updatedAt = Date.now();
      item.revision++;
      this.observeProcess(item);
      try { previous.kill(); } catch { /* The exited process may have been released. */ }
      this.host.invalidateUi?.(item.ownerSession);
      return this.metadata(item, context);
    } finally {
      this.restarting.delete(item.id);
    }
  }
  async runQuickCommand(tabId: string, command: QuickCommand, context: ToolContext) {
    const source = this.owned(context, tabId);
    if (!context.workspacePath || isRemotePath(context.workspacePath))
      throw new Error("Quick command startup is unavailable in this workspace");
    const cwd = await workingDirectory(context.workspacePath);
    const shell = await this.shellProgram({}, context, cwd);
    const launch = await prepareQuickCommandShell(shell, cwd, this.host.storagePath);
    this.owned(context, source.id);
    const tab = await this.open({}, context, false, undefined, { ...launch, name: command.label });
    const item = this.sessions.get(tab.tabId);
    if (!item) throw new Error("Terminal closed before startup completed");
    try {
      await waitForQuickCommandShell(this.port(item.id, context), launch.readyMarker, context.signal);
      await this.show(item, context);
      this.owned(context, item.id);
      if (!item.alive) throw new Error("Terminal closed before startup completed");
      item.process.write(quickCommandInput({ ...command, appendEnter: true }, item.shell));
      return this.metadata(item, context);
    } catch (error) {
      const restore = this.focused.get(this.scope(context)) === item.id;
      this.kill(item);
      if (restore && this.sessions.get(source.id) === source)
        this.focused.set(this.scope(context), source.id);
      throw error;
    }
  }
  async show(item: ControlledTerminal, context: ToolContext) {
    if (!this.host.panels) throw new Error("Terminal panel host unavailable");
    this.focused.set(this.scope(context), item.id);
    await this.host.panels.open(
      PANEL_ID,
      item.panelResource ?? JSON.stringify({ tabId: item.id }),
      context,
    );
  }
  async send(
    input: { tabId?: string; input?: string; keys?: string[] },
    context: ToolContext,
  ) {
    const item = this.owned(context, input.tabId);
    const textMode = typeof input.input === "string" && input.input.length > 0;
    const keyMode = Array.isArray(input.keys) && input.keys.length > 0;
    if (textMode === keyMode)
      throw new Error("Provide exactly one of input or keys");
    if (!item.alive) throw new Error("Terminal process has exited");
    let data = textMode ? input.input! : resolveTerminalKeys(input.keys!);
    if (keyMode && input.keys!.length > 64)
      throw new Error("keys accepts at most 64 entries");
    if (textMode && !/[\r\n]$/.test(data)) data += "\r";
    await this.host.command!(context).execute("yomni.process.write", {
      processId: item.process.processId,
      data,
    });
    this.focused.set(this.scope(context), item.id);
    return { ...this.metadata(item, context), ok: true };
  }
  read(input: { tabId?: string; cursor?: number }, context: ToolContext) {
    const item = this.owned(context, input.tabId);
    const { baseOffset, nextCursor } = item.output;
    const requested = Math.max(0, Math.floor(input.cursor ?? baseOffset));
    const raw = item.output.slice(requested);
    return {
      ...this.metadata(item, context),
      text: stripAnsi(raw),
      raw,
      baseOffset,
      cursor: requested,
      nextCursor,
      lostOutput: requested < baseOffset,
      revision: item.revision,
    };
  }
  scrollback(input: { tabId: string; clearThrough?: number }, context: ToolContext) {
    const item = this.owned(context, input.tabId);
    const clearOffsets = item.scrollbackClears?.filter((offset) => offset >= item.output.baseOffset) ?? [];
    const { clearThrough } = input;
    if (clearThrough !== undefined) {
      if (!Number.isSafeInteger(clearThrough) || clearThrough < 0 || clearThrough > item.output.nextCursor)
        throw new Error("Terminal output position unavailable");
      if (clearThrough > (clearOffsets.at(-1) ?? -1)) {
        // Restart keeps the panel's logical cursor but starts a new PTY at zero.
        item.process.clearScrollback?.(item.output.nextCursor - clearThrough);
        clearOffsets.push(clearThrough);
      }
    }
    item.scrollbackClears = clearOffsets;
    return { clearOffsets };
  }
  async writeRaw(tabId: string, data: string, context: ToolContext) {
    const item = this.owned(context, tabId);
    if (!item.alive) throw new Error("Terminal process has exited");
    await this.host.command!(context).execute("yomni.process.write", {
      processId: item.process.processId,
      data,
    });
  }
  port(tabId: string, context: ToolContext): PluginTerminalPort {
    const item = this.owned(context, tabId);
    return {
      get processId() { return item.process.processId; },
      assertAvailable: () => { this.owned(context, tabId); },
      close: (options) => {
        if (options?.viewOnly && item.retained && item.alive) return;
        if (this.sessions.get(item.id) === item) this.kill(item);
      },
      snapshot: () => {
        const current = this.owned(context, tabId);
        const frame = current.process.frame;
        return {
          id: current.id,
          shell: current.shell,
          cwd: current.cwd,
          size: { cols: current.cols, rows: current.rows },
          ...(frame && !current.scrollbackClears?.length &&
            frame.cursor >= current.output.baseOffset && frame.cursor <= current.output.nextCursor
            ? { frame } : {}),
          raw: current.output.replay(),
          baseOffset: current.output.baseOffset,
          nextCursor: current.output.nextCursor,
          alive: current.alive,
          exitCode: current.exitCode,
        };
      },
      write: (data) => {
        this.owned(context, tabId);
        if (!item.alive) throw new Error("Terminal process has exited");
        if (!item.checkingFinish) item.process.write(data);
      },
      resize: (cols, rows) => {
        this.owned(context, tabId);
        item.process.resize(cols, rows);
        item.cols = cols;
        item.rows = rows;
      },
      pauseOutput: () => this.owned(context, tabId).process.pauseOutput?.(),
      subscribe: (output, exit) => {
        this.owned(context, tabId);
        const listener = { output, exit };
        item.listeners.add(listener);
        return () => {
          item.listeners.delete(listener);
        };
      },
    };
  }
  async resize(
    input: { tabId?: string; cols: number; rows: number },
    context: ToolContext,
  ) {
    const item = this.owned(context, input.tabId);
    const cols = Math.max(2, Math.min(500, Math.floor(input.cols)));
    const rows = Math.max(1, Math.min(300, Math.floor(input.rows)));
    if (!Number.isFinite(cols) || !Number.isFinite(rows))
      throw new Error("Invalid terminal dimensions");
    await this.host.command!(context).execute("yomni.process.resize", {
      processId: item.process.processId,
      cols,
      rows,
    });
    item.cols = cols;
    item.rows = rows;
    return this.metadata(item, context);
  }
  async wait(
    input: { tabId?: string; timeoutMs?: number; idleMs?: number },
    context: ToolContext,
  ) {
    const item = this.owned(context, input.tabId);
    const timeoutMs = Math.max(1000, Math.floor(input.timeoutMs ?? 30000));
    const idleMs = Math.max(
      100,
      Math.min(5000, Math.floor(input.idleMs ?? 500)),
    );
    const started = Date.now();
    let revision = item.revision;
    let quiet = Date.now();
    while (item.alive && Date.now() - started < timeoutMs) {
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(100, idleMs)),
      );
      this.owned(context, item.id);
      if (revision !== item.revision) {
        revision = item.revision;
        quiet = Date.now();
      }
      if (Date.now() - quiet >= idleMs) break;
    }
    this.owned(context, item.id);
    const lostOutput = item.delivered < item.output.baseOffset;
    const text = stripAnsi(item.output.slice(item.delivered));
    item.delivered = item.output.nextCursor;
    return {
      ...this.metadata(item, context),
      text,
      lostOutput,
      timedOut: item.alive && Date.now() - started >= timeoutMs,
    };
  }
  async finishAgent(
    panel: string,
    context: { sessionId?: string | undefined; projectId?: string | undefined; signal: AbortSignal },
    interrupt = false,
  ): Promise<ManagedTerminalFinishResult> {
    const item = [...this.sessions.values()].find(
      (session) => session.panelResource === panel && session.ownerSession === context.sessionId && session.projectId === context.projectId,
    );
    // The panel can be closed before a PTY is bound or after it is released.
    if (!item) return { ok: true };
    if (!item.requestFinish) throw new Error("The agent terminal is unavailable.");
    if (item.finishing) throw new Error("The agent terminal is already switching to Chat.");
    item.finishing = true;
    try {
      if (item.alive) {
        const signal = AbortSignal.any([context.signal, this.host.signal]);
        const ready = await new Promise<true | "busy">((resolve, reject) => {
          const done = () => {
            item.listeners.delete(listener);
            signal.removeEventListener("abort", canceled);
          };
          const fail = (error: unknown) => {
            done();
            if (error && typeof error === "object" && "code" in error && error.code === MANAGED_TERMINAL_BUSY)
              resolve("busy");
            else reject(error);
          };
          const exit = () => { done(); resolve(true); };
          const listener = { output: () => {}, exit };
          const canceled = () => fail(signal.reason);
          signal.throwIfAborted();
          item.listeners.add(listener);
          signal.addEventListener("abort", canceled, { once: true });
          try {
            const result = item.requestFinish!({ interrupt });
            item.checkingFinish = result instanceof Promise;
            void Promise.resolve(result).then((ready) => { if (ready) exit(); }, fail);
          } catch (error) {
            fail(error);
          }
        });
        if (ready === "busy") return { ok: false, reason: "busy" };
      }
      await item.releaseProgram?.();
      this.kill(item);
      return { ok: true };
    } finally {
      item.finishing = false;
      item.checkingFinish = false;
    }
  }
  linkEnvironment(tabId: string, context: ToolContext) {
    const { cwd, wslLocation, process, alive } = this.owned(context, tabId);
    return { cwd, wslLocation, processId: process.processId, alive };
  }
  splitEnvironment(tabId: string, context: ToolContext) {
    const item = this.owned(context, tabId);
    if (!item.alive) throw new Error("Terminal process has exited");
    return {
      cwd: item.cwd,
      wslLocation: item.wslLocation,
      resource: item.panelResource ?? JSON.stringify({ tabId: item.id }),
      shellPath: item.wslLocation || item.restartLaunch ? item.shell : undefined,
      connection: item.process.remoteConnection?.(),
    };
  }
  assertOwned(tabId: string, context: ToolContext): void {
    this.owned(context, tabId);
  }
  async close(input: { tabId?: string }, context: ToolContext, hide = true) {
    const item = this.owned(context, input.tabId);
    this.kill(item);
    const remaining = [...this.sessions.values()].filter(
      (value) =>
        value.ownerSession === context.sessionId &&
        value.projectId === context.projectId,
    );
    const next = remaining.at(-1)?.id;
    if (next) this.focused.set(this.scope(context), next);
    else this.focused.delete(this.scope(context));
    if (hide)
      await this.host.panels?.close(
        PANEL_ID,
        item.panelResource ?? JSON.stringify({ tabId: item.id }),
        context,
      );
    return {
      ...this.metadata(item, context),
      alive: false,
      ok: true,
      activeTabId: next ?? null,
    };
  }
  async focus(input: { tabId: string }, context: ToolContext) {
    const item = this.owned(context, input.tabId);
    await this.show(item, context);
    return this.metadata(item, context);
  }
  async focusReference(
    input: { source: { tabId: string }; reference: string },
    context: ToolContext,
  ) {
    const source = this.owned(context, input.source.tabId);
    const tabId = terminalReferenceTabId(input.reference);
    const target = tabId ? this.sessions.get(tabId) : undefined;
    if (!target || source.projectId !== target.projectId || source.root !== target.root)
      throw new Error("Terminal reference unavailable");

    const assertAvailable = () => {
      context.signal.throwIfAborted();
      this.host.signal.throwIfAborted();
      if (this.sessions.get(source.id) !== source || this.sessions.get(target.id) !== target)
        throw new Error("Terminal reference unavailable");
      if (isRemotePath(source.root)) {
        const connection = source.alive && source.process.remoteConnection?.();
        if (!connection || !target.alive || target.process.remoteConnection?.() !== connection)
          throw new Error("Terminal reference unavailable");
      } else if (source !== target && (source.wslLocation || target.wslLocation)) {
        const a = source.wslLocation;
        const b = target.wslLocation;
        if (!a?.distribution || a.distribution !== b?.distribution || a.user !== b.user)
          throw new Error("Terminal reference unavailable");
      }
    };
    assertAvailable();
    const panels = this.host.panels;
    if (!panels) throw new Error("Terminal panel navigation unavailable");
    const resource = target.panelResource ?? JSON.stringify({ tabId: target.id });
    if (target.ownerSession === source.ownerSession) {
      await panels.open(PANEL_ID, resource, context);
    } else {
      if (!panels.reveal) throw new Error("Terminal panel navigation unavailable");
      await panels.reveal(PANEL_ID, resource, context, { sessionId: target.ownerSession, assertAvailable });
    }
    assertAvailable();
    this.focused.set(this.scope({ sessionId: target.ownerSession, projectId: target.projectId }), target.id);
    return { opened: true };
  }
  list(context: ToolContext) {
    context.signal.throwIfAborted();
    this.host.signal.throwIfAborted();
    const scope = this.scope(context);
    return {
      activeTabId: this.focused.get(scope) ?? null,
      terminals: [...this.sessions.values()]
        .filter(
          (item) =>
            item.ownerSession === context.sessionId &&
            item.projectId === context.projectId &&
            item.root === context.workspacePath,
        )
        .map((item) => this.metadata(item, context)),
    };
  }
  output(tabId: string, cursor: number, context: ToolContext) {
    return this.read({ tabId, cursor }, context);
  }
  private kill(item: ControlledTerminal) {
    if (this.sessions.get(item.id) !== item) return;
    const wasAlive = item.alive;
    item.alive = false;
    this.sessions.delete(item.id);
    item.stopObserving?.();
    item.cleanup();
    if (wasAlive)
      notifyTerminalListeners(item.listeners, (listener) =>
        listener.exit({ id: item.id, exitCode: item.exitCode ?? -1 }),
      );
    item.listeners.clear();
    if (item.invalidationTimer) clearTimeout(item.invalidationTimer);
    const scope = `${item.ownerSession}:${item.projectId ?? ""}`;
    if (this.focused.get(scope) === item.id) this.focused.delete(scope);
    try {
      item.process.kill();
    } catch {
      /* The host may have released the process before its panel closed. */
    }
  }
  dispose() {
    for (const item of [...this.sessions.values()]) this.kill(item);
    this.focused.clear();
    this.scopes.clear();
  }
  deleteSession(event: {
    readonly projectId?: string;
    readonly sessionId: string;
  }) {
    const scope = this.scope(event);
    if (!this.scopes.has(scope)) this.scopes.set(scope, new AbortController());
    this.scopes.get(scope)!.abort();
    for (const item of [...this.sessions.values()])
      if (
        item.ownerSession === event.sessionId &&
        item.projectId === event.projectId
      )
        this.kill(item);
  }
}
