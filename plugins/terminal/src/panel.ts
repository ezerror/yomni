import type { PluginContext } from "@yomni/contracts/plugin";
import type { AgentPluginCapabilities } from "@yomni/plugin-sdk/agent";
import type { DesktopPluginCapabilities } from "@yomni/plugin-sdk/desktop";

import manifest from "../yomni-manifest.json";
import {
  browserLoopbackTarget,
  normalizeBrowserUrl,
  diagnosticError,
  terminalFailureCode,
  terminalHandoffError,
  type PluginCommandDeclaration,
} from "@yomni/contracts";
import type { ModelCliTerminalLaunchRequest } from "@yomni/contracts/model-cli";
import type { PluginRegistration, PluginUiRequest } from "@yomni/plugin-sdk";
import type { ToolContext } from "@yomni/plugin-sdk/agent";
import { basename, dirname, isRemotePath, remotePath } from "@yomni/plugin-sdk/workspace-path";
import type { TerminalControl, TerminalProgram } from "./control";
import type { ConversationTerminals } from "./conversation-terminal";
import { resolveTerminalFile } from "./terminal-link-target";
import { withWorkspaceOperation } from "@yomni/plugin-sdk/workspace-services";
import { TerminalQuickCommands } from "./quick-commands";
import type { QuickCommandChange } from "../shared/quick-commands";
import { terminalReferenceFocusCommand } from "../shared/terminal-reference";

type DomainPluginContext = PluginContext & AgentPluginCapabilities & DesktopPluginCapabilities;

function reconnectNotice(error: unknown, locale: string) {
  const zh = locale.startsWith("zh");
  switch (diagnosticError(error).code) {
    case "PTY_ENDED":
      return zh
        ? "原终端已结束或保留记录已失效。请新建终端。"
        : "The original terminal ended or its saved connection expired. Open a new terminal.";
    case "PTY_IN_USE":
      return zh
        ? "原终端已在其他窗口打开。请切换到该窗口。"
        : "This terminal is already open. Switch to its other window.";
    case "PTY_ACCOUNT":
      return zh
        ? "无法确认原终端所属账号。请检查当前账号后重新打开对话。"
        : "Could not verify the terminal account. Check your account and reopen the conversation.";
    case "PTY_STORAGE":
    case "EACCES":
    case "EIO":
      return zh
        ? "无法读取终端保留记录。请检查本地存储，或新建终端。"
        : "Could not read the saved terminal connection. Check local storage or open a new terminal.";
    case "PTY_WORKSPACE":
    case "ENOENT":
      return zh
        ? "原终端的工作目录不可用。请检查项目目录后重试。"
        : "The original working directory is unavailable. Check the project directory and try again.";
    default:
      return zh
        ? "无法接回原终端。请重新打开对话，或新建终端。"
        : "Could not reconnect to this terminal. Reopen the conversation or open a new terminal.";
  }
}

export function terminalStartupFailure(error: unknown, prepared: boolean, signal: AbortSignal) {
  const deadline = signal.aborted && signal.reason?.name === "TimeoutError";
  const detail = diagnosticError(deadline ? signal.reason : error);
  const invalidDirectory = prepared && error instanceof Error &&
    /Cannot create process, error code: 267\b/.test(error.message);
  const code = deadline ? "TERMINAL_TIMEOUT" : invalidDirectory ? "TERMINAL_PATH" :
    terminalFailureCode(detail) ?? (prepared ? "TERMINAL_PROCESS" : "TERMINAL_PREPARE");
  return terminalHandoffError(code, "Could not start the linked terminal.", error);
}

/** One registration source; stream output remains on the existing PTY port. */
export function registerTerminalPanel(
  yomni: PluginRegistration<DomainPluginContext>,
  control: TerminalControl,
  conversationTerminals?: ConversationTerminals,
) {
  const quickCommands = new TerminalQuickCommands(yomni.context.storagePath);
  for (const definition of manifest.declarations.provides.commands.filter(
    (c) => !c.id.startsWith("yomni.terminal.presentation."),
  )) {
    yomni.command.register({
      ...(definition as PluginCommandDeclaration),
      inputSchema: definition.inputSchema,
      requiredPermissions: definition.requiredPermissions,
      run(input, execution) {
        const value = input as Record<string, unknown>;
        const context = execution.context;
        switch (definition.id) {
          case "yomni.terminal.detect":
            return (async () => {
              context.signal.throwIfAborted();
              const { detectTerminalOptions, detectWslDistributions } =
                await import("./terminal-detection");
              const shells = await detectTerminalOptions(context.signal);
              const distributions = await detectWslDistributions(
                context.signal,
              );
              context.signal.throwIfAborted();
              return { shells, distributions };
            })();
          case "yomni.terminal.open":
            if (typeof value.agentLaunchTicket === "string") {
              const service = yomni.context.services?.connections;
              if (!service || !context.workspacePath || isRemotePath(context.workspacePath))
                throw new Error("Local agent launch unavailable");
              if (!context.sessionId) {
                const panels = yomni.context.panels;
                if (!panels) throw new Error("Terminal panel host unavailable");
                // The host creates the opening conversation before mounting the terminal.
                return panels.open("yomni.terminal.panel", JSON.stringify({
                  agentLaunchTicket: value.agentLaunchTicket,
                }), context);
              }
              return service.call("resolveTerminalLaunch", { ticket: value.agentLaunchTicket }, {
                projectId: context.projectId, sessionId: context.sessionId, signal: context.signal,
              }).then((program) => control.open({}, context, true, undefined, program as TerminalProgram));
            }
            return control.open(
              value as Parameters<TerminalControl["open"]>[0],
              context,
            );
          case "yomni.terminal.send":
            return control.send(
              value as Parameters<TerminalControl["send"]>[0],
              context,
            );
          case "yomni.terminal.read":
            return control.read(
              value as Parameters<TerminalControl["read"]>[0],
              context,
            );
          case "yomni.terminal.resize":
            return control.resize(value as never, context);
          case "yomni.terminal.scrollback":
            return control.scrollback(value as Parameters<TerminalControl["scrollback"]>[0], context);
          case "yomni.terminal.quick-commands.list":
            control.assertOwned(String(value.tabId), context);
            return quickCommands.list(context.projectId, context.signal);
          case "yomni.terminal.quick-commands.change":
            control.assertOwned(String(value.tabId), context);
            return quickCommands.change(value as QuickCommandChange, context.projectId, context.signal);
          case "yomni.terminal.quick-commands.run-new":
            return (async () => {
              const tabId = String(value.tabId);
              control.assertOwned(tabId, context);
              const { commands } = await quickCommands.list(context.projectId, context.signal);
              const command = commands.find((item) => item.id === value.id && item.revision === value.revision);
              if (!command) throw new Error("Quick command changed or is unavailable");
              return control.runQuickCommand(tabId, command, context);
            })();
          case "yomni.terminal.wait":
            return control.wait(
              value as Parameters<TerminalControl["wait"]>[0],
              context,
            );
          case "yomni.terminal.close":
            return control.close(
              value as Parameters<TerminalControl["close"]>[0],
              context,
            );
          case "yomni.terminal.focus":
            return control.focus(value as never, context);
          case terminalReferenceFocusCommand:
            return control.focusReference(value as Parameters<TerminalControl["focusReference"]>[0], context);
          case "yomni.terminal.restart":
            return control.restart({ tabId: String(value.tabId) }, context);
          case "yomni.terminal.retain":
            return control.retain(String(value.tabId), value.enabled === true, context);
          case "yomni.terminal.split":
            return withWorkspaceOperation(yomni.context, context, async () => {
              const panels = yomni.context.panels;
              if (!panels) throw new Error("Terminal panel host unavailable");
              const tabId = String(value.tabId);
              const source = control.splitEnvironment(tabId, context);
              const remote = isRemotePath(source.cwd);
              if ((remote && !source.connection) ||
                (source.wslLocation && !source.wslLocation.distribution))
                throw new Error("Terminal execution environment unavailable");
              const directory = typeof value.cwd === "string"
                ? await resolveTerminalFile(".", source.cwd, {
                    workingDirectory: value.cwd,
                    wslLocation: source.wslLocation,
                    signal: context.signal,
                  })
                : { kind: "directory", path: source.cwd };
              if (directory?.kind !== "directory")
                throw new Error("The terminal's working directory is unavailable");
              const opened = await control.open({
                cwd: remote ? remotePath(directory.path).path : directory.path,
                shellPath: source.shellPath,
                wsl: source.wslLocation,
              }, context, false);
              try {
                const active = control.splitEnvironment(tabId, context);
                if (remote && (active.connection !== source.connection ||
                  control.splitEnvironment(opened.tabId, context).connection !== source.connection))
                  throw new Error("The terminal's SSH connection has changed");
                await panels.open("yomni.terminal.panel", JSON.stringify({ tabId: opened.tabId }), context, {
                  splitFrom: {
                    resource: source.resource,
                    axis: value.axis as "horizontal" | "vertical",
                  },
                });
                return { opened: true };
              } catch (error) {
                // A cancelled placement can revoke the request while its session still owns the child.
                await control.close({ tabId: opened.tabId }, { ...context, signal: yomni.context.signal }, false).catch(() => {});
                throw error;
              }
            });
          case "yomni.terminal.list":
            return control.list(context);
          case "yomni.terminal.input":
            return control
              .writeRaw(String(value.tabId), String(value.data), context)
              .then(() => ({ ok: true }));
          case "yomni.terminal.link":
            return (async () => {
              const { cwd, wslLocation, processId, alive } = control.linkEnvironment(String(value.tabId), context);
              const shell = yomni.context.services?.shell;
              if (typeof value.url === "string") {
                const url = normalizeBrowserUrl(value.url);
                const destination = value.action === "browser" ? "provider" : "system";
                if (isRemotePath(cwd) && browserLoopbackTarget(new URL(url))) {
                  if (!alive) throw new Error("The terminal's SSH connection has closed");
                  return execution.command.execute("yomni.host.browser.open", {
                    url,
                    workspaceProcessId: processId,
                    destination,
                  });
                }
                if (destination === "provider")
                  return execution.command.execute("yomni.host.browser.open", { url });
                if (!shell) throw new Error("Web link unavailable");
                await shell.call("openExternal", { url }, context);
                return { opened: true };
              }
              if (value.action === "system" && isRemotePath(cwd))
                throw new Error("Open remote files and folders in Yomni");
              const target = await withWorkspaceOperation(yomni.context, context, () =>
                resolveTerminalFile(
                  String(value.path ?? ""), cwd, {
                    workingDirectory: typeof value.cwd === "string" ? value.cwd : undefined,
                    wslLocation,
                    signal: context.signal,
                  },
                ));
              context.signal.throwIfAborted();
              if (value.action !== "system") return target ? {
                ...target,
                copyPath: isRemotePath(target.path) ? remotePath(target.path).path : target.path,
                ...(target.kind === "file" ? { containingFolder: dirname(target.path) } : {}),
              } : null;
              if (!shell || !target)
                throw new Error("System file opening unavailable");
              const error = await shell.call("openPath", { path: target.path }, context);
              if (error) throw new Error("Could not open the file");
              return { opened: true };
            })();
          default:
            throw new Error("Unknown terminal command");
        }
      },
    });
  }
  if (!yomni.context.resourcePath) return;
  // A new availability generation must not join revoked startup work.
  const scopes = new WeakMap<
    AbortSignal,
    {
      tabs: Map<string, string>;
      pending: Map<string, Promise<string>>;
      transfers: Map<string, () => void>;
    }
  >();
  const stateFor = (context: ToolContext) => {
    const signal =
      yomni.context.resources?.signal(context) ?? yomni.context.signal;
    signal.throwIfAborted();
    yomni.context.signal.throwIfAborted();
    let state = scopes.get(signal);
    if (!state) {
      state = { tabs: new Map(), pending: new Map(), transfers: new Map() };
      scopes.set(signal, state);
      const current = state;
      signal.addEventListener(
        "abort",
        () => {
          current.tabs.clear();
          current.pending.clear();
        },
        { once: true },
      );
    }
    return { ...state, signal };
  };
  const resourceInput = (request: PluginUiRequest) => {
    try {
      const value = JSON.parse(request.resource || "{}");
      return {
        tabId: typeof value?.tabId === "string" ? value.tabId : "",
        conversationTerminal: typeof value?.conversationTerminal === "string" ? value.conversationTerminal : undefined,
        handoffSession: typeof value?.handoffSession === "string" ? value.handoffSession : undefined,
        ticket:
          typeof value?.agentLaunchTicket === "string"
            ? value.agentLaunchTicket
            : undefined,
      };
    } catch {
      return { tabId: "" };
    }
  };
  const key = (request: PluginUiRequest, context: ToolContext) =>
    JSON.stringify([
      context.projectId,
      context.sessionId,
      context.workspacePath,
      request.resource ?? "",
    ]);
  const ensureTab = async (request: PluginUiRequest, context: ToolContext) => {
    const { tabId: explicit, ticket, handoffSession } = resourceInput(request);
    if (request.reconnectOnly && ticket) throw new Error("Retained terminal unavailable");
    if (explicit && control.list(context).terminals.some((tab) => tab.tabId === explicit)) {
      control.assertOwned(explicit, context);
      return explicit;
    }
    if (explicit && (ticket || !/^[a-f0-9-]{36}$/i.test(explicit)))
      throw new Error("Terminal tab unavailable");
    const { tabs, pending, transfers, signal } = stateFor(context);
    const scope = key(request, context);
    const existing = tabs.get(scope);
    if (
      existing &&
      control.list(context).terminals.some((tab) => tab.tabId === existing)
    )
      return existing;
    const started = pending.get(scope);
    if (started) return started;
    const opening = (async () => {
      const launch = ticket ? new AbortController() : undefined;
      let program: TerminalProgram | undefined;
      try {
        if (ticket && launch) {
          if (isRemotePath(context.workspacePath))
            throw terminalHandoffError("TERMINAL_WORKSPACE", "Local agent launch unavailable");
          const services = yomni.context.services;
          const serviceScope = {
            projectId: context.projectId,
            sessionId: context.sessionId,
            signal: context.signal,
          };
          const agentLaunch = services?.agentLaunch;
          if (agentLaunch) {
            const input: ModelCliTerminalLaunchRequest = {
              ticket,
              lifetime: AbortSignal.any([signal, launch.signal]),
            };
            program = (await agentLaunch.call("redeem", input, serviceScope)) as TerminalProgram;
          } else if (services?.connections) {
            program = (await services.connections.call(
              "resolveTerminalLaunch", { ticket }, serviceScope,
            )) as TerminalProgram;
          } else {
            throw terminalHandoffError("TERMINAL_UNAVAILABLE", "Local agent launch unavailable");
          }
          if ("release" in program) {
            const managed = program;
            program = {
              ...managed,
              release: () => {
                launch.abort();
                return managed.release();
              },
            };
          }
        }
        const tab = await control.open({}, context, false, request.resource ?? "", program,
          explicit || request.reconnectOnly ? { tabId: explicit } : undefined);
        if (ticket) {
          const port = control.port(tab.tabId, { ...context, signal });
          const abort = () => {
            transfers.delete(scope);
            if (tabs.get(scope) === tab.tabId) tabs.delete(scope);
            launch?.abort();
            port.close?.();
          };
          context.signal.addEventListener("abort", abort, { once: true });
          if (context.signal.aborted) {
            abort();
            context.signal.throwIfAborted();
          }
          transfers.set(scope, () => {
            transfers.delete(scope);
            context.signal.removeEventListener("abort", abort);
          });
        }
        signal.throwIfAborted();
        tabs.set(scope, tab.tabId);
        return tab.tabId;
      } catch (error) {
        launch?.abort();
        if (ticket && handoffSession && handoffSession === context.sessionId)
          throw terminalStartupFailure(error, program !== undefined, context.signal);
        throw error;
      }
    })();
    pending.set(scope, opening);
    try {
      return await opening;
    } finally {
      if (pending.get(scope) === opening) pending.delete(scope);
    }
  };
  const conversationViews = new Map<string, Awaited<ReturnType<ConversationTerminals["prepare"]>>>();
  yomni.context.signal.addEventListener("abort", () => conversationViews.clear(), { once: true });
  yomni.ui.renderer({
    id: "yomni.terminal.panel",
    scope: "conversation",
    hostRenderer: "terminal",
    nativeCapabilities: ["terminal"],
    requiredPermissions: [
      "yomni.process.spawn",
      "yomni.fs.read",
      "yomni.storage.read",
      "yomni.storage.write",
    ],
    // Temporary action transport: 65536 characters may expand sixfold in JSON.
    commandLimits: { maxInputChars: 400_000 },
    commands: [
      ...["input", "resize", "close", "read", "list", "link", "scrollback", "split", "restart", "retain"].map(
        (name) => `yomni.terminal.${name}`,
      ),
      "yomni.files.open",
      "yomni.host.browser.open",
      terminalReferenceFocusCommand,
      "yomni.terminal.quick-commands.list",
      "yomni.terminal.quick-commands.change",
      "yomni.terminal.quick-commands.run-new",
    ],
    launcher: {
      multiple: true,
      defaultRegion: "bottom",
      defaultOrder: 0,
      title: "Terminal",
      description:
        "Keep this terminal bound to its opening conversation and directory",
      icon: "terminal",
      locales: {
        "zh-CN": {
          title: "终端",
          description: "保留打开时会话和目录的交互终端",
        },
      },
    },
    bindTerminal(request, context) {
      if (resourceInput(request).conversationTerminal) {
        const view = conversationViews.get(key(request, context));
        if (!view) throw new Error("Open the terminal in its task conversation.");
        const port = view.port(request.locale.startsWith("zh"));
        return { snapshot: () => port.snapshot(), write: (value) => port.write(value),
          resize: () => port.resize(), subscribe: (output) => port.subscribe(output),
          close: () => {
            port.close();
            const binding = key(request, context);
            if (conversationViews.get(binding) === view) conversationViews.delete(binding);
          } };
      }
      const { tabs, transfers } = stateFor(context);
      const resource = key(request, context);
      const tabId = resourceInput(request).tabId || tabs.get(resource);
      if (!tabId) throw new Error("Terminal tab unavailable");
      const port = control.port(tabId, context);
      transfers.get(resource)?.();
      return {
        ...port,
        get processId() { return port.processId; },
        close(options) {
          port.close?.(options);
          if (!options?.viewOnly && tabs.get(resource) === tabId) tabs.delete(resource);
        },
      };
    },
    async render(request, context) {
      const conversationId = resourceInput(request).conversationTerminal;
      if (conversationId) {
        if (!conversationTerminals) throw new Error("Enable the task terminal provider.");
        const prepared = await conversationTerminals.prepare(conversationId, context);
        conversationViews.set(key(request, context), prepared);
        return { title: request.locale.startsWith("zh") ? "任务终端" : "Task terminal",
          data: { kind: "conversation", tabId: prepared.id, cwd: context.workspacePath, restartable: false,
            config: (await yomni.context.config?.read())?.values ?? {},
            binding: { projectId: context.projectId, sessionId: context.sessionId, root: context.workspacePath } },
          children: [] };
      }
      const title = request.locale.startsWith("zh") ? "终端" : "Terminal";
      const { ticket, handoffSession } = resourceInput(request);
      const agentLaunch = !!ticket;
      const scope = stateFor(context).signal;
      const binding = {
        projectId: context.projectId,
        sessionId: context.sessionId,
        root: context.workspacePath,
      };
      try {
        const config = (await yomni.context.config?.read())?.values ?? {};
        const tabId = await ensureTab(request, context);
        const terminal = control.read({ tabId }, context);
        return {
          title: terminal.panelTitle ?? (agentLaunch ? terminal.title : title),
          data: {
            tabId,
            binding,
            cwd: terminal.cwd,
            restartable: terminal.restartable,
            agentLaunch,
            conpty: process.platform === "win32" && !isRemotePath(terminal.cwd),
            ...(terminal.retained !== undefined ? { retained: terminal.retained } : {}),
            shiftEnter: terminal.shiftEnter,
            windowsInputRecords:
              process.platform === "win32" &&
              !!terminal.shiftEnter &&
              !/^wsl(?:\.exe)?$/i.test(basename(terminal.shellPath)),
            config,
          },
          children: [],
        };
      } catch (error) {
        console.warn("Terminal panel startup failed", diagnosticError(error));
        if (agentLaunch && handoffSession === context.sessionId) throw error;
        const reconnect = request.reconnectOnly || resourceInput(request).tabId ||
          diagnosticError(error).code?.startsWith("PTY_");
        // A new shell has no port to bind after a failed launch. Propagate
        // its classified error before binding so the host can retry opening
        // the panel and capture the actual cause in diagnostics.
        if (!agentLaunch && !reconnect && !scope.aborted)
          throw terminalStartupFailure(error, true, context.signal);
        return {
          title,
          data: {
            binding,
            newLaunchRequired: true,
            startupError: agentLaunch
              ? request.locale.startsWith("zh")
                ? "无法启动智能体。请检查启动命令，再从标签栏重新打开。"
                : "Could not start the agent. Check the launch command and open a new tab."
              : reconnect ? reconnectNotice(error, request.locale)
                : request.locale.startsWith("zh") ? "原会话已关闭。请重新打开对话。"
                  : "This session closed. Reopen the conversation.",
            cwd: context.workspacePath,
            config: {},
          },
          children: [],
        };
      }
    },
  });
}
