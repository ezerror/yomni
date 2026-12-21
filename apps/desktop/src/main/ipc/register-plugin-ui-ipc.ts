import { slotBatchKind, slotReadBatchLimit } from "../../shared/slot-reads";
import { withNativeWindow } from "../platform/native-window-context";
import { hostIpcResult } from "./host-ipc-result";
import type { SandboxDocuments } from "../plugin-surfaces/sandbox-documents";
import type { HostPanelReply } from "../../shared/host-panel-transport";
import {
  isPublicCommand,
  publicCommandOperation,
  uiDescriptorSlotId,
} from "@yomni/contracts";
import {
  HostPanelTerminal,
  HostPanelTerminals,
} from "../plugin-surfaces/host-panel-terminal";
import {
  terminalResourceBinding,
  type TerminalResourceBinding,
} from "../terminal/resource-binding";
import { ToolSlotService } from "../plugin-surfaces/tool-slot-service";
import {
  slotRequestSchema,
  FrontendServiceBroker,
  frontendServiceCallSchema,
  frontendServiceOpenSchema,
  frontendServiceChannelSchema,
  ServiceError,
} from "@yomni/plugin-host";
import { randomUUID } from "node:crypto";
import { BrowserWindow, ipcMain, dialog } from "electron";
import { writeFile } from "node:fs/promises";
import { z } from "zod";
import type { PluginSlotRequest, PluginSlotSnapshot } from "@yomni/contracts";
import type { PluginService } from "../plugins/plugin-service";
import { WORKSPACE_MODE_SLOT } from "@yomni/contracts";
import type { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
import type { WebPreviewService } from "../web-preview/web-preview-service";
import {
  commandSchema as webCommandSchema,
  rectangleSchema,
} from "../web-preview/policy";

import { parseNativeConversationInput } from "../plugin-surfaces/native-conversation-input";
import type { NativeWorkbenchSource } from "../plugin-surfaces/native-workbench-source";

const requestSchema = z
  .object({
    id: z.string().min(1).max(200),
    mountId: z.string().uuid().optional(),
    resource: z.string().max(4000).optional(),
    presentation: z.literal("message").optional(),
    toolCallId: z.string().min(1).max(200).optional(),
    approvalId: z.string().uuid().optional(),
    sessionId: z.union([z.string().uuid(), z.literal("")]),
    projectId: z.string().min(1).max(200).optional(),
    locale: z.string().max(30),
    tool: z
      .object({
        name: z.string().max(64),
        input: z.unknown(),
        result: z.string().optional(),
      })
      .strict()
      .optional(),
    action: z
      .object({
        id: z.string().max(120),
        value: z.string().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const slotCallSchema = z
  .object({
    slot: z.string().min(1),
    projectId: z.string().min(1).optional(),
    sessionId: z.string().min(1).optional(),
    locale: z.string().max(30),
    request: slotRequestSchema,
  })
  .strict();

class HostPanelCancelledError extends Error {
  constructor() {
    super("Panel request cancelled");
    this.name = "AbortError";
  }
}

export function registerPluginUiIpc(
  plugins: PluginService,
  executor: Pick<AgentToolsClient, "view">,
  webPages?: () => WebPreviewService,
  documents?: SandboxDocuments,
  workspaceContexts?: Pick<
    import("@yomni/plugin-sdk/workspace-bindings").ConversationWorkspaceClient,
    "context"
  >,
  requestSignal?: (contents: Electron.WebContents) => AbortSignal,
  nativeWorkbenches?: () => Pick<
    import("../plugin-surfaces/surface-service").SurfaceService,
    "requestHostConversation" | "listHostModels" | "pickHostWorkspaceDirectory"
  >,
  diagnostics?: Pick<import("../infrastructure/diagnostic-log").DiagnosticLog, "record">,
) {
  ipcMain.handle("plugins:host-renderer", async (event, input: unknown) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host renderer required");
    const { id, projectId, presentation } = z
      .object({
        id: z.string().min(1).max(200),
        presentation: z.literal("message").optional(),
        projectId: z.string().min(1).max(200).optional(),
      })
      .strict()
      .parse(input);
    const scopeId = projectId ?? "";
    const descriptor = plugins.uiList(scopeId, undefined, id).find((item) => item.id === id);
    if (
      !descriptor ||
      ![
        "yomni.ui.panel",
        "yomni.ui.workbench",
        "yomni.tool.result",
        "yomni.tool.approval",
        "yomni.composer.environment",
        "yomni.conversation.before-composer",
        "yomni.conversation.header",
      ].includes(descriptor.slot) ||
      !descriptor.hostRenderer
    )
      throw new Error("Host renderer unavailable");
    if (presentation && !descriptor.messagePresentation)
      throw new Error("Message presentation unavailable");
    return plugins.hostRenderer(
      descriptor.owner,
      scopeId,
      (presentation && descriptor.messageRenderer) || descriptor.hostRenderer,
    );
  });
  // Sibling controls resolve the same workspace while mounting. Share only
  // overlapping reads within one window lifetime, never permissions or views.
  type WorkspaceInput = { projectId?: string; sessionId?: string };
  type WorkspaceLookup = ReturnType<NonNullable<typeof workspaceContexts>["context"]>;
  const lookups = new WeakMap<AbortSignal, Map<string, WorkspaceLookup>>();
  function resolveWorkspace(input: WorkspaceInput, signal?: AbortSignal, action = false) {
    if (!workspaceContexts || (!input.sessionId && !input.projectId)) return input;
    if (!signal) return workspaceContexts.context(input);
    signal.throwIfAborted();
    let pending = lookups.get(signal);
    if (action) {
      pending?.clear();
      return workspaceContexts.context(input, { signal });
    }
    if (!pending) {
      pending = new Map();
      lookups.set(signal, pending);
    }
    const key = JSON.stringify([input.projectId, input.sessionId]);
    const existing = pending.get(key);
    if (existing) return existing;
    const reading = workspaceContexts.context(input, { signal });
    pending.set(key, reading);
    const release = () => {
      if (pending.get(key) === reading) pending.delete(key);
    };
    void reading.then(release, release);
    return reading;
  }
  const bindUiRequest = async (
    input: unknown,
    signal?: AbortSignal,
    kind: "view" | "command" = "view",
  ) => {
    const request = requestSchema.parse(input);
    if (request.toolCallId || request.approvalId || request.tool)
      throw new Error("Tool presentation requires unified slots");
    const scopeInput = {
      ...(request.projectId ? { projectId: request.projectId } : {}),
      ...(request.sessionId ? { sessionId: request.sessionId } : {}),
    };
    const scope = await resolveWorkspace(scopeInput, signal, kind === "command" || !!request.action);
    const descriptor = plugins
      .uiList(scope.projectId ?? "", request.sessionId, request.id)
      .find((item) => item.id === request.id);
    if (
      !descriptor ||
      descriptor.slot === "yomni.tool.result" ||
      descriptor.slot === "yomni.tool.approval"
    )
      throw new Error(
        "Plugin view unavailable. Enable its provider and open it again.",
      );
    const { projectId: _requestedProject, ...data } = request;
    return {
      request: {
        ...data,
        ...(scope.projectId ? { projectId: scope.projectId } : {}),
      } as import("@yomni/contracts").PluginUiRequest,
      context: {
        ...(scope.projectId ? { projectId: scope.projectId } : {}),
        sessionId: request.sessionId,
        ...("path" in scope && scope.path
          ? { workspacePath: scope.path as string }
          : {}),
        runId: "",
        signal: AbortSignal.any([
          AbortSignal.timeout(kind === "command" ? 150000 : 5000),
          ...(signal ? [signal] : []),
        ]),
      },
    };
  };
  const requestUi = async (input: unknown, signal?: AbortSignal) => {
    const bound = await bindUiRequest(input, signal);
    return plugins.uiRequest(bound.request, bound.context);
  };
  const hostPanels = new Map<
    string,
    {
      sender: number;
      request: import("@yomni/contracts").PluginUiRequest;
      owner: string;
      ownerSignal: AbortSignal;
      projectId: string;
      workspacePath?: string;
      controller: AbortController;
      active: boolean;
      terminal?: HostPanelTerminal;
      lifetime: AbortController;
      pickedWorkspaceDirectories?: Set<string>;
    }
  >();
  // Keep only ownership of revoked tokens until their window navigates/closes.
  // Late renderer reads are cancellation, while unknown/foreign tokens still fail.
  const closedHostPanels = new Map<string, number>();
  const hostPanelTerminals = new HostPanelTerminals();
  const frontendServices = new FrontendServiceBroker();
  const closeHostPanel = (token: string, viewOnly = false) => {
    const panel = hostPanels.get(token);
    if (!panel) return;
    frontendServices.revoke(panel);
    hostPanels.delete(token);
    closedHostPanels.set(token, panel.sender);
    documents?.release(token);
    try {
      webPages?.().containers.release(token);
    } finally {
      try {
        panel.terminal?.close(viewOnly);
      } finally {
        const reason = new HostPanelCancelledError();
        panel.lifetime.abort(reason);
        panel.controller.abort(reason);
      }
    }
  };
  const hostPanelWindows = new WeakSet<Electron.WebContents>();
  const terminalWindowVisible = (contents: Electron.WebContents) => {
    const window = BrowserWindow.fromWebContents(contents);
    return Boolean(window && window.isVisible() && !window.isMinimized());
  };
  type SlotEvent = Electron.IpcMainInvokeEvent | Electron.IpcMainEvent;
  const hostOnly = (event: SlotEvent) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host renderer required");
  };
  const terminalSignal = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("parsed"), id: z.string(), cursor: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) }).strict(),
    z.object({ kind: z.literal("motion"), id: z.string(), data: z.string().max(48).regex(/^\x1b\[<\d+;\d+;\d+M$/) }).strict(),
  ]);
  ipcMain.on("plugins:host-panel-terminal-signal", (event, token: unknown, raw: unknown) => {
    if (typeof token !== "string" || event.senderFrame !== event.sender.mainFrame) return;
    const panel = hostPanels.get(token);
    if (!panel?.terminal || panel.sender !== event.sender.id || panel.ownerSignal.aborted) return;
    const input = terminalSignal.safeParse(raw);
    if (!input.success) return;
    const data = input.data;
    if (data.kind === "parsed") panel.terminal.acknowledge(data.id, data.cursor);
    else if (panel.active) {
      // Pending motion can become obsolete when a panel closes or loses its lease.
      try { panel.terminal.write(data.id, data.data); }
      catch { /* A non-motion input still reports errors through the request path. */ }
    }
  });
  const toolSlots = new ToolSlotService(plugins, executor);
  const windowSlots = new Map<
    string,
    {
      scope: string;
      controller: AbortController;
      mounts: Set<string>;
      pending: number;
    }
  >();
  const slotWindows = new WeakSet<Electron.WebContents>();
  const slotCall = async (event: SlotEvent, raw: unknown) => {
    hostOnly(event);
    const value = slotCallSchema.parse(raw);
    if (
      value.request.operation === "mount" &&
      value.request.slot !== value.slot
    )
      throw new Error("Plugin UI slot mismatch");
    const scope = JSON.stringify([
      value.slot,
      value.projectId,
      value.sessionId,
    ]);
    const key = `window:${event.sender.id}:${scope}`;
    const owner = plugins.slotOwner(value.slot);
    if (!owner) {
      if (value.request.operation === "dispose") {
        const previous = windowSlots.get(key);
        if (previous?.scope === scope) {
          previous.controller.abort();
          windowSlots.delete(key);
        }
        return null;
      }
      throw new ServiceError("UNAVAILABLE", "Plugin UI slot unavailable");
    }
    let binding = windowSlots.get(key);
    if (value.request.operation === "mount" && !binding) {
      binding = {
        scope,
        controller: new AbortController(),
        mounts: new Set(),
        pending: 0,
      };
      windowSlots.set(key, binding);
    }
    if (!binding || binding.scope !== scope) {
      if (value.request.operation === "dispose") return null;
      throw new ServiceError("UNAVAILABLE", "Plugin UI slot scope changed");
    }
    if (!slotWindows.has(event.sender)) {
      slotWindows.add(event.sender);
      const prefix = `window:${event.sender.id}:`;
      const close = () => {
        for (const [name, entry] of windowSlots)
          if (name.startsWith(prefix)) {
            entry.controller.abort();
            windowSlots.delete(name);
          }
      };
      event.sender.once("destroyed", close);
      event.sender.on(
        "did-start-navigation",
        (_event, _url, _inPlace, mainFrame) => {
          if (mainFrame) close();
        },
      );
    }
    const lease = binding;
    ++lease.pending;
    try {
      const result = await withNativeWindow(
        BrowserWindow.fromWebContents(event.sender)!,
        () =>
          plugins.slotCall(
            key,
            owner,
            value.request,
            {
              ...(value.projectId ? { projectId: value.projectId } : {}),
              sessionId: value.sessionId ?? "",
              runId: "",
              signal: binding.controller.signal,
            },
            {
              id: value.slot,
              sessionId: value.sessionId ?? "",
              locale: value.locale,
            },
          ),
      );
      if (
        value.request.operation === "mount" &&
        typeof result === "object" &&
        result &&
        "id" in result &&
        typeof result.id === "string"
      )
        lease.mounts.add(result.id);
      if (value.request.operation === "dispose")
        lease.mounts.delete(value.request.mount);
      return result;
    } finally {
      if (
        !--lease.pending &&
        !lease.mounts.size &&
        windowSlots.get(key) === lease
      ) {
        lease.controller.abort();
        windowSlots.delete(key);
      }
    }
  };
  ipcMain.on("plugins:slot-reads", (event, batch: unknown) => {
    if (!Array.isArray(batch) || batch.length > slotReadBatchLimit) return;
    // Resolve siblings in one renderer task when they finish together.
    // Sibling controls can finish in separate microtasks or I/O callbacks.
    // Give only those reads the current poll phase to coalesce. Subscription
    // pulls and slot mounting never wait for other results.
    const controls = batch.length > 1 && batch.every(item => item?.channel === "plugins:ui-request");
    let ready: { id: string; result: unknown; unavailable(): void }[] = [];
    const flush = () => {
      const completed = ready;
      ready = [];
      if (event.sender.isDestroyed() || !event.senderFrame) return;
      if (completed.length > 1) {
        try {
          event.reply("plugins:slot-read-results", completed.map(({ id, result }) => ({ id, result })));
          return;
        } catch {
          // Isolate a non-serializable result from the rest of the batch.
        }
      }
      for (const { id, result, unavailable } of completed) {
        try {
          event.reply("plugins:slot-read-result", id, result);
        } catch {
          unavailable();
        }
      }
    };
    for (const item of batch) {
      if (typeof item?.id !== "string") continue;
      // Each entry still passes host, schema, lease and contribution checks.
      const unavailable = () => {
        if (event.sender.isDestroyed() || !event.senderFrame) return;
        event.reply("plugins:slot-read-result", item.id, {
          ok: false,
          error: { code: "UNAVAILABLE", source: "plugin-service", message: "Slot reply unavailable", retryable: true },
        });
      };
      const view = item.channel === "plugins:ui-request";
      if (view ? item.input?.action != null : !slotBatchKind(item.input?.request)) {
        unavailable();
        continue;
      }
      const response = view
        ? uiRequest(event, item.input)
        : hostIpcResult(() => slotCall(event, item.input));
      void response
        .then((result) => {
          ready.push({ id: item.id, result, unavailable });
          if (ready.length === 1) {
            if (controls) setImmediate(flush);
            else queueMicrotask(flush);
          }
        })
        .catch(unavailable);
    }
  });
  ipcMain.handle("plugins:slot-call", (event, raw: unknown) =>
    hostIpcResult(() => slotCall(event, raw)),
  );
  // The existing host page shares the generic adapter until its UI migration is complete.
  ipcMain.handle("plugins:workspace-slot-call", (event, raw: unknown) => {
    const value = z
      .object({
        projectId: z.string().optional(),
        sessionId: z.string().optional(),
        locale: z.string().max(30),
        request: slotRequestSchema,
      })
      .strict()
      .parse(raw);
    const request =
      value.request.operation === "mount" ||
      value.request.operation === "update"
        ? { ...value.request, context: { locale: value.locale } }
        : value.request;
    return hostIpcResult(() =>
      slotCall(event, {
        slot: WORKSPACE_MODE_SLOT,
        locale: value.locale,
        request,
      }),
    );
  });
  const toolSlotWindows = new WeakSet<Electron.WebContents>();
  ipcMain.handle("plugins:tool-slot-open", async (event, raw: unknown) => {
    hostOnly(event);
    const binding = z
      .object({
        sessionId: z.string().uuid(),
        locale: z.string().max(30),
        phase: z.enum(["approval", "result"]),
        callId: z.string().min(1).max(200),
      })
      .strict()
      .parse(raw);
    if (!toolSlotWindows.has(event.sender)) {
      toolSlotWindows.add(event.sender);
      const senderId = event.sender.id;
      event.sender.once("destroyed", () => toolSlots.closeOwner(senderId));
      event.sender.on(
        "did-start-navigation",
        (_event, _url, _inPlace, mainFrame) => {
          if (mainFrame) toolSlots.closeOwner(senderId);
        },
      );
    }
    return hostIpcResult(() => toolSlots.open(event.sender.id, binding));
  });
  ipcMain.handle(
    "plugins:tool-slot-call",
    (event, token: unknown, raw: unknown) => {
      hostOnly(event);
      const input = z
        .union([
          slotRequestSchema,
          z.object({ operation: z.literal("close") }).strict(),
        ])
        .parse(raw);
      return hostIpcResult(() =>
        withNativeWindow(BrowserWindow.fromWebContents(event.sender)!, () =>
          toolSlots.callTransport(
            event.sender.id,
            z.string().uuid().parse(token),
            input,
          ),
        ),
      );
    },
  );
  ipcMain.handle("plugins:host-panel-open", async (event, raw: unknown, resourceTicket?: unknown) => {
    hostOnly(event);
    if (!hostPanelWindows.has(event.sender)) {
      hostPanelWindows.add(event.sender);
      const senderId = event.sender.id;
      const closeOwned = () => {
        for (const [token, panel] of hostPanels)
          if (panel.sender === senderId) closeHostPanel(token, true);
        for (const [token, sender] of closedHostPanels)
          if (sender === senderId) closedHostPanels.delete(token);
      };
      event.sender.once("destroyed", closeOwned);
      const window = BrowserWindow.fromWebContents(event.sender)!;
      const syncTerminalVisibility = () => {
        const visible = terminalWindowVisible(event.sender);
        for (const panel of hostPanels.values())
          if (panel.sender === senderId) panel.terminal?.setActive(panel.active && visible);
      };
      window.on("show", syncTerminalVisibility);
      window.on("hide", syncTerminalVisibility);
      window.on("minimize", syncTerminalVisibility);
      window.on("restore", syncTerminalVisibility);
      event.sender.on(
        "did-start-navigation",
        (_event, _url, _inPlace, mainFrame) => {
          if (mainFrame) closeOwned();
        },
      );
    }
    const request = requestSchema.extend({
      reconnectOnly: z.literal(true).optional(),
      preparation: z.object({
        owner: z.string().min(1), projectId: z.string().min(1), version: z.number().int().positive(),
      }).strict().optional(),
    }).parse(raw);
    if (
      request.action ||
      request.tool ||
      request.toolCallId ||
      request.approvalId
    )
      throw new Error("Invalid host panel request");
    const { reconnectOnly, preparation, ...scopeRequest } = request;
    const admitted = await bindUiRequest(scopeRequest, requestSignal?.(event.sender));
    const projectId = admitted.context.projectId ?? "";
    const descriptor = plugins
      .uiList(projectId, request.sessionId, request.id)
      .find((item) => item.id === request.id);
    if (
      !descriptor ||
      ![
        "yomni.ui.panel",
        "yomni.ui.workbench",
        "yomni.conversation.header",
      ].includes(descriptor.slot) ||
      !descriptor.hostRenderer
    )
      throw new Error("Host panel unavailable");
    if (preparation && (
      !descriptor.prepareOnRestore || descriptor.slot !== "yomni.ui.panel" ||
      descriptor.scope === "project" || descriptor.nativeCapabilities?.length ||
      descriptor.sandboxDocuments || descriptor.frontend || !request.sessionId ||
      reconnectOnly || request.presentation || preparation.owner !== descriptor.owner ||
      preparation.projectId !== projectId || preparation.version !== descriptor.restoreVersion
    )) throw new Error("Panel is not eligible for background restore");
    if (request.presentation && !descriptor.messagePresentation)
      throw new Error("Message presentation unavailable");
    if (reconnectOnly && !descriptor.nativeCapabilities?.includes("terminal"))
      throw new Error("Panel does not support terminal reconnection");
    const ownerSignal = plugins.resourceSignal(descriptor.owner);
    ownerSignal.throwIfAborted();
    await plugins.hostRenderer(
      descriptor.owner,
      projectId,
      (request.presentation && descriptor.messageRenderer) || descriptor.hostRenderer,
      "validate",
    );
    const controller = new AbortController();
    const workspacePath = admitted.context.workspacePath;
    const bound: import("@yomni/contracts").PluginUiRequest = {
      id: request.id,
      ...(reconnectOnly ? { reconnectOnly } : {}),
      sessionId: request.sessionId,
      locale: request.locale,
      ...(admitted.context.projectId
        ? { projectId: admitted.context.projectId }
        : {}),
      ...(request.resource ? { resource: request.resource } : {}),
      ...(request.presentation ? { presentation: request.presentation } : {}),
    };
    const context = {
      ...(admitted.context.projectId
        ? { projectId: admitted.context.projectId }
        : {}),
      sessionId: request.sessionId,
      ...(workspacePath ? { workspacePath } : {}),
      runId: "user-interface",
      signal: AbortSignal.any([controller.signal, ownerSignal]),
    };
    const token = randomUUID();
    const lifetime = new AbortController();
    const lease = descriptor.nativeCapabilities?.includes("terminal")
      ? hostPanelTerminals.reserve(
          JSON.stringify([
            event.sender.id,
            descriptor.owner,
            projectId,
            request.sessionId,
            request.id,
            request.resource ?? "",
          ]),
        )
      : undefined;
    let terminal: HostPanelTerminal | undefined;
    let preparedCommands: string[] | undefined;
    let view: import("@yomni/contracts").PluginUiView;
    try {
      if (preparation && descriptor.prepareOnRestore?.resources &&
          typeof resourceTicket === "string" && z.string().uuid().safeParse(resourceTicket).success) {
        context.signal.throwIfAborted();
        // This receipt grants no port, data or command access.
        event.senderFrame?.send("plugins:panel-resources-admitted", resourceTicket);
      }
      view = await plugins.uiRequest(bound, {
        ...context,
        signal: AbortSignal.any([context.signal, AbortSignal.timeout(5000)]),
      });
      context.signal.throwIfAborted();
      if (preparation) {
        preparedCommands = descriptor.prepareOnRestore?.commands?.filter(id =>
          plugins.commandAvailable(descriptor.owner, id, context, bound, descriptor.commands ?? []),
        );
      }
      if (lease) {
        const data = view.data as
          | { startupError?: unknown; newLaunchRequired?: unknown }
          | undefined;
        if (data?.newLaunchRequired === true && typeof data.startupError === "string") {
          // A terminal can present a restart instruction without a live PTY.
          lease.close();
        } else {
          terminal = lease.bind(
            plugins.bindTerminal(bound, {
              ...context,
              signal: AbortSignal.any([lifetime.signal, ownerSignal]),
            }),
            (stage, durationMs) => {
              void diagnostics?.record(descriptor.owner, {
                operation: "terminal.panel." + stage, level: "info", durationMs,
              }, bound.sessionId);
            },
          );
        }
      }
    } catch (error) {
      lease?.close();
      controller.abort();
      lifetime.abort();
      throw error;
    }
    hostPanels.set(token, {
      sender: event.sender.id,
      request: bound,
      owner: descriptor.owner,
      ownerSignal,
      projectId,
      ...(workspacePath ? { workspacePath } : {}),
      controller,
      active: true,
      ...(terminal ? { terminal } : {}),
      lifetime,
    });
    if (event.sender.isDestroyed()) {
      closeHostPanel(token);
      throw new Error("Host panel owner closed");
    }
    if (descriptor.nativeCapabilities?.includes("web-preview")) {
      try {
        if (!webPages) throw new Error("Native page host unavailable");
        webPages().bindHost(token, {
          parent: BrowserWindow.fromWebContents(event.sender)!,
          owner: descriptor.owner,
          projectId,
          request: bound,
          persistentSession: descriptor.persistentSession,
          nativeHandlers: descriptor.nativeHandlers,
          signal: AbortSignal.any([lifetime.signal, ownerSignal]),
          assert: () => {
            const current = plugins
              .uiList(projectId, bound.sessionId, bound.id)
              .find(
                (item) =>
                  item.owner === descriptor.owner && item.id === bound.id,
              );
            if (
              !current?.hostRenderer ||
              !current.nativeCapabilities?.includes("web-preview")
            )
              throw new Error("Native page capability unavailable");
          },
          release: () => closeHostPanel(token),
        });
      } catch (error) {
        closeHostPanel(token);
        throw error;
      }
    }
    return {
      token,
      slot: descriptor.slot === "yomni.ui.workbench" ? "workbench" : "panel",
      slotId: uiDescriptorSlotId(descriptor),
      ...(projectId && projectId !== "independent" ? { projectId } : {}),
      workspacePath,
      ...(preparedCommands ? { preparedCommands } : {}),
      view,
    };
  });
  const callHostPanel = async (
    event: Electron.IpcMainInvokeEvent,
    raw: unknown,
  ) => {
    hostOnly(event);
    const { token, operation, input } = z
      .object({
        token: z.string().uuid(),
        operation: z.enum([
          "document-open",
          "document-release",
          "document-gesture",
          "terminal-attach",
          "terminal-write",
          "terminal-acknowledge",
          "web-command",
          "web-layout",
          "web-capture",
          "settings-open",
          "conversation-open",
          "native-models",
          "native-request",
          "native-pick-workspace",
          "snapshot",
          "action",
          "read-asset",
          "save-file",
          "yomni.command.execute",
          "yomni.command.isAvailable",
          "providers",
          "services.call",
          "services.open",
          "services.next",
          "services.close",
          "slots",
          "suspend",
          "resume",
          "close",
        ]),
        input: z.unknown().optional(),
      })
      .strict()
      .parse(raw);
    const panel = hostPanels.get(token);
    // Unmount may finish releasing documents or suspending after the lease closes.
    if (
      !panel &&
      (operation === "close" ||
        operation === "suspend" ||
        operation === "document-release")
    )
      return;
    if (!panel && closedHostPanels.get(token) === event.sender.id)
      throw new HostPanelCancelledError();
    if (!panel || panel.sender !== event.sender.id)
      throw new Error("Host panel closed");
    if (operation === "web-layout") {
      const layout = z
        .object({ bounds: rectangleSchema, frame: rectangleSchema })
        .strict()
        .parse(input);
      if (!layout.bounds.visible) {
        webPages?.().containers.hide(token);
        return;
      }
    }
    if (operation === "close") {
      closeHostPanel(token, (input as { viewOnly?: boolean } | undefined)?.viewOnly === true);
      return;
    }
    if (operation === "suspend") {
      panel.active = false;
      panel.terminal?.setActive(false);
      webPages?.().containers.suspend(token, false);
      panel.controller.abort(new HostPanelCancelledError());
      return;
    }
    panel.ownerSignal.throwIfAborted();
    if (operation === "resume") {
      if (panel.active) return;
      panel.controller = new AbortController();
      panel.active = true;
      panel.terminal?.setActive(terminalWindowVisible(event.sender));
      webPages?.().containers.suspend(token, true);
      return;
    }
    // Terminal streams already hold an owner-bound lease. Validate the lease
    // directly on this hot path instead of enumerating every UI contribution.
    if (operation === "terminal-write" || operation === "terminal-acknowledge") {
      if (!panel.terminal) throw new Error("Terminal capability unavailable");
      if (operation === "terminal-acknowledge") {
        const { id, cursor } = z.object({
          id: z.string(), cursor: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
        }).strict().parse(input);
        return panel.terminal.acknowledge(id, cursor);
      }
      if (!panel.active) throw new HostPanelCancelledError();
      const { id, data } = z.object({ id: z.string(), data: z.string() }).strict().parse(input);
      return panel.terminal.write(id, data);
    }
    // Suspension revokes reads immediately. Channel cleanup remains idempotent
    // through the existing broker, including its source/channel ownership check.
    if (
      !panel.active &&
      operation !== "terminal-attach" &&
      operation !== "services.close"
    )
      throw new HostPanelCancelledError();
    const descriptor = plugins
      .uiList(panel.projectId, panel.request.sessionId, panel.request.id)
      .find(
        (item) => item.id === panel.request.id && item.owner === panel.owner,
      );
    if (!descriptor?.hostRenderer) throw new Error("Host panel unavailable");
    if (panel.request.presentation && !descriptor.messagePresentation)
      throw new Error("Message presentation unavailable");
    if (
      ["native-models", "native-request", "native-pick-workspace"].includes(
        operation,
      )
    ) {
      if (!nativeWorkbenches)
        throw new Error("Native conversation workbench unavailable");
      const source: NativeWorkbenchSource = {
        owner: panel.owner,
        projectId: panel.projectId,
        request: panel.request,
        parent: BrowserWindow.fromWebContents(event.sender)!,
        signal: AbortSignal.any([
          panel.controller.signal,
          panel.lifetime.signal,
          panel.ownerSignal,
        ]),
        pickedWorkspaceDirectories: (panel.pickedWorkspaceDirectories ??=
          new Set()),
        available: () => hostPanels.get(token) === panel && panel.active,
      };
      if (operation === "native-models")
        return nativeWorkbenches().listHostModels(source);
      if (operation === "native-pick-workspace")
        return nativeWorkbenches().pickHostWorkspaceDirectory(source);
      return nativeWorkbenches().requestHostConversation(
        source,
        parseNativeConversationInput(input),
      );
    }
    if (operation.startsWith("services.")) {
      const source = {
        key: panel,
        signal: AbortSignal.any([panel.controller.signal, panel.ownerSignal]),
        scope: {
          ...(panel.projectId ? { projectId: panel.projectId } : {}),
          ...(panel.request.sessionId
            ? { sessionId: panel.request.sessionId }
            : {}),
        },
        handle: (
          alias: string,
          binding?: import("@yomni/contracts").ServiceBinding,
          scope?: import("@yomni/contracts").ServiceCallScope,
        ) =>
          plugins.frontendServiceHandle(
            panel.owner,
            alias,
            scope ?? {
              ...(panel.projectId ? { projectId: panel.projectId } : {}),
            },
            binding,
          ),
      };
      return hostIpcResult(() =>
        withNativeWindow(BrowserWindow.fromWebContents(event.sender)!, () => {
          if (operation === "services.call")
            return frontendServices.call(
              source,
              frontendServiceCallSchema.parse(input),
            );
          if (operation === "services.open")
            return frontendServices.open(
              source,
              frontendServiceOpenSchema.parse(input),
            );
          const { id } = frontendServiceChannelSchema.parse(input);
          if (operation === "services.next")
            return frontendServices.next(source, id);
          return frontendServices.close(source, id);
        }),
      );
    }
    const signal = AbortSignal.any([
      panel.controller.signal,
      panel.ownerSignal,
      AbortSignal.timeout(
        operation === "yomni.command.execute"
          ? (descriptor.commandLimits?.timeoutMs ?? 150000)
          : operation === "providers"
            ? 150000
            : (descriptor.actionLimits?.timeoutMs ?? 5000),
      ),
    ]);
    const context = {
      ...(panel.projectId ? { projectId: panel.projectId } : {}),
      sessionId: panel.request.sessionId,
      ...(panel.workspacePath ? { workspacePath: panel.workspacePath } : {}),
      runId: "user-interface",
      signal,
    };
    if (operation.startsWith("document-")) {
      if (!descriptor.sandboxDocuments || !documents)
        throw new Error("Sandbox documents unavailable");
      if (operation === "document-open")
        return documents.open(event.sender, token, input);
      if (operation === "document-release") {
        documents.release(token, z.string().max(200).parse(input));
        return;
      }
      return documents.consume(event.sender.id, token, input);
    }
    if (operation === "snapshot")
      return plugins.uiRequest(panel.request, context);
    if (operation === "action") {
      const action = requestSchema.shape.action.unwrap().parse(input);
      return withNativeWindow(BrowserWindow.fromWebContents(event.sender)!, () => plugins.uiRequest(
        {
          ...panel.request,
          action: {
            id: action.id,
            ...(action.value === undefined ? {} : { value: action.value }),
          },
        },
        context,
      ));
    }
    if (operation === "read-asset") {
      const path = z.string().min(1).max(1024).parse(input);
      const asset = await plugins.hostRendererAsset(
        panel.owner,
        panel.projectId,
        (panel.request.presentation && descriptor.messageRenderer) || descriptor.hostRenderer,
        path,
      );
      return { bytes: asset.body, mime: asset.mime };
    }
    if (operation === "save-file") {
      const file = z
        .object({
          name: z
            .string()
            .min(1)
            .max(255)
            .regex(/^[^/\\]+$/u),
          bytes: z.instanceof(Uint8Array),
        })
        .strict()
        .parse(input);
      const parent = BrowserWindow.fromWebContents(event.sender)!;
      const result = await dialog.showSaveDialog(parent, {
        defaultPath: file.name,
      });
      if (result.canceled || !result.filePath) return false;
      panel.controller.signal.throwIfAborted();
      await writeFile(result.filePath, file.bytes);
      return true;
    }
    if (operation.startsWith("web-")) {
      if (!descriptor.nativeCapabilities?.includes("web-preview") || !webPages)
        throw new Error("Native page capability unavailable");
      signal.throwIfAborted();
      if (operation === "web-command")
        return webPages().hostCommand(token, webCommandSchema.parse(input));
      if (operation === "web-capture") return webPages().hostCapture(token);
      const layout = z
        .object({ bounds: rectangleSchema, frame: rectangleSchema })
        .strict()
        .parse(input);
      return webPages().hostLayout(token, layout.bounds, layout.frame);
    }
    if (operation === "conversation-open") {
      const { sessionId } = z
        .object({ sessionId: z.string().uuid() })
        .strict()
        .parse(input);
      if (!workspaceContexts)
        throw new Error("Conversation context provider unavailable");
      const target = await workspaceContexts.context({ sessionId }, { signal });
      const targetProject = target.projectId ?? "";
      if (
        targetProject !== panel.projectId &&
        (descriptor.slot !== "yomni.ui.workbench" ||
          !plugins.canSchedule(panel.owner, targetProject || panel.projectId) ||
          (targetProject &&
            !plugins
              .uiList(targetProject, sessionId, panel.request.id)
              .some(
                (item) =>
                  item.id === panel.request.id && item.owner === panel.owner,
              )))
      )
        throw new Error("Conversation outside panel scope");
      event.sender.send("surfaces:open-conversation", {
        ...(target.projectId ? { projectId: target.projectId } : {}),
        sessionId,
      });
      return;
    }
    if (operation === "settings-open") {
      const value = z
        .object({ page: z.string().max(120).optional() })
        .strict()
        .parse(input ?? {});
      event.sender.send("surfaces:open-settings", {
        id: panel.owner,
        page: value.page ?? "",
      });
      return;
    }
    if (operation === "terminal-attach") {
      if (
        !descriptor.nativeCapabilities?.includes("terminal") ||
        !panel.terminal
      )
        throw new Error("Terminal capability unavailable");
      const { flowControl } = z.object({ flowControl: z.boolean().optional() }).strict().parse(input ?? {});
      return panel.terminal.attach((value) => {
        if (!event.sender.isDestroyed() && hostPanels.get(token) === panel)
          event.sender.send("plugins:host-panel-terminal", { token, ...value });
      }, flowControl, panel.active && terminalWindowVisible(event.sender));
    }
    if (operation === "providers") {
      const value = z
        .object({
          operation: z.enum(["available", "execute"]),
          id: z.string().min(1).max(120),
          version: z.number().int().positive(),
          input: z.unknown().optional(),
        })
        .strict()
        .parse(input);
      const allowed = descriptor.capabilities ?? [];
      if (value.operation === "available")
        return plugins.providerAvailable(
          panel.owner,
          value.id,
          value.version,
          context,
          panel.request,
          allowed,
          descriptor.requiredPermissions,
        );
      if (
        (JSON.stringify(value.input) ?? "").length >
        (descriptor.actionLimits?.maxValueChars ?? 4000)
      )
        throw new Error("Provider input too large");
      const result = await plugins.providerExecute(
        panel.owner,
        value.id,
        value.version,
        value.input,
        context,
        panel.request,
        allowed,
        descriptor.requiredPermissions,
      );
      signal.throwIfAborted();
      if (
        JSON.stringify(result ?? null).length >
        (descriptor.viewLimits?.maxChars ?? 100000)
      )
        throw new Error("Provider result too large");
      return result;
    }
    if (operation === "yomni.command.isAvailable") {
      const { id } = z
        .object({ id: z.string().min(1).max(120) })
        .strict()
        .parse(input);
      return plugins.commandAvailable(
        panel.owner,
        id,
        context,
        panel.request,
        isPublicCommand(id) ? [id] : (descriptor.commands ?? []),
      );
    }
    if (operation === "yomni.command.execute") {
      const call = z
        .object({ id: z.string().max(120), input: z.unknown() })
        .strict()
        .parse(input);
      if (isPublicCommand(call.id))
        return plugins.publicCall(
          plugins.publicSource(
            panel.owner,
            {
              ...context,
              signal: AbortSignal.any([
                panel.controller.signal,
                panel.ownerSignal,
              ]),
            },
            panel.request,
            BrowserWindow.fromWebContents(event.sender)!,
            `host:${token}`,
            descriptor.commands ?? [],
          ),
          publicCommandOperation(call.id),
          call.input,
        );
      if (!descriptor.commands?.includes(call.id))
        throw new Error("Command not admitted by this panel");
      const result = await withNativeWindow(
        BrowserWindow.fromWebContents(event.sender)!,
        () => plugins.uiCommand(panel.request, context, call.id, call.input),
      );
      signal.throwIfAborted();
      return result;
    }
    if (JSON.stringify(input).length > 2_100_000)
      throw new Error("Slot request too large");
    return hostIpcResult(() =>
      withNativeWindow(BrowserWindow.fromWebContents(event.sender)!, () =>
        plugins.slotCall(
          `host:${token}`,
          panel.owner,
          slotRequestSchema.parse(input),
          {
            ...context,
            signal: AbortSignal.any([
              panel.controller.signal,
              panel.ownerSignal,
            ]),
          },
          panel.request,
        ),
      ),
    );
  };
  ipcMain.handle(
    "plugins:host-panel-call",
    async (event, raw: unknown): Promise<HostPanelReply> => {
      const token = z.object({ token: z.string() }).parse(raw).token;
      const ownerSignal = hostPanels.get(token)?.ownerSignal;
      try {
        return { status: "ok", value: await callHostPanel(event, raw) };
      } catch (error) {
        if (
          error instanceof HostPanelCancelledError ||
          (error !== null &&
            typeof error === "object" &&
            "code" in error &&
            error.code === "CANCELLED") ||
          (ownerSignal?.aborted && error === ownerSignal.reason)
        )
          return { status: "cancelled" };
        throw error;
      }
    },
  );
  ipcMain.handle("yomni.ui.command.execute", async (event, raw: unknown) => {
    hostOnly(event);
    const value = z
      .object({
        request: requestSchema.omit({ action: true }).strict(),
        id: z.string().min(1).max(120),
        input: z.unknown(),
      })
      .strict()
      .parse(raw);
    const window = BrowserWindow.fromWebContents(event.sender)!;
    if (!requestSignal) throw new Error("Native window source unavailable");
    const signal = requestSignal(event.sender);
    const bound = await bindUiRequest(value.request, signal, "command");
    return withNativeWindow(window, () =>
      plugins.uiCommand(bound.request, bound.context, value.id, value.input),
    );
  });
  const uiRequest = async (event: SlotEvent, input: unknown) => {
    hostOnly(event);
    const window = BrowserWindow.fromWebContents(event.sender)!;
    if (!requestSignal) throw new Error("Native window source unavailable");
    return hostIpcResult(async () => {
      const signal = requestSignal(event.sender);
      signal.throwIfAborted();
      try {
        return await withNativeWindow(window, () => requestUi(input, signal));
      } catch (error) {
        // A page that has closed has no view to receive an in-flight response.
        // Keep real failures observable while its window and account are live.
        if (
          signal.aborted ||
          window.isDestroyed() ||
          event.sender.isDestroyed()
        )
          return { children: [] };
        throw error;
      }
    });
  };
  ipcMain.handle("plugins:ui-request", uiRequest);
  ipcMain.handle("plugins:ui-unmount", async (event, input: unknown) => {
    hostOnly(event);
    const request = requestSchema.parse(input);
    if (!request.mountId || request.action)
      throw new Error("Mounted UI request required");
    // Cleanup belongs to the admitted mount, even after its business scope is removed.
    await plugins.uiUnmount(
      request as import("@yomni/contracts").PluginUiRequest,
      {
        sessionId: request.sessionId,
        runId: "ui-unmount",
        signal: AbortSignal.timeout(5000),
      },
    );
  });
  plugins.onUiChanged((event) => {
    for (const [token, panel] of hostPanels) {
      if (event.owner && event.owner !== panel.owner) continue;
      if (
        !plugins
          .uiList(panel.projectId, panel.request.sessionId, panel.request.id)
          .some(
            (item) =>
              item.id === panel.request.id && item.owner === panel.owner,
          )
      )
        closeHostPanel(token);
    }
    for (const window of BrowserWindow.getAllWindows())
      if (!window.isDestroyed())
        window.webContents.send("plugins:ui-changed", event);
  });
  return Object.assign(requestUi, {
    resourcePanels(): ReadonlyMap<string, TerminalResourceBinding> {
      const bindings = new Map<string, TerminalResourceBinding>();
      for (const panel of hostPanels.values()) {
        if (panel.ownerSignal.aborted || panel.lifetime.signal.aborted) continue;
        const resource = panel.terminal?.resourceIds();
        if (!resource) continue;
        bindings.set(
          resource.processId,
          terminalResourceBinding(
            panel.request,
            panel.owner,
            resource.terminalId,
            panel.projectId,
          ),
        );
      }
      return bindings;
    },
  });
}
