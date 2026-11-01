import type { SandboxDocuments } from "../plugin-surfaces/sandbox-documents";
import type { HostPanelReply } from "../../shared/host-panel-transport";
import { registerProviderIpc } from "../plugins/providers/register-provider-ipc";
import { PLUGIN_UI_MAX_EXPLICIT_CHARS } from "@anypal/contracts";
import { isPublicCommand, publicCommandOperation } from "@anypal/contracts";
import { assertUiRequestTransport } from "../plugin-surfaces/policy";
import { registerNavigationIpc } from "../plugins/navigation/register-navigation-ipc";
import {
  HostPanelTerminal,
  HostPanelTerminals,
} from "../plugin-surfaces/host-panel-terminal";
import { ToolSlotService } from "../plugin-surfaces/tool-slot-service";
import {
  slotRequestSchema,
  FrontendServiceBroker,
  frontendServiceCallSchema,
  frontendServiceOpenSchema,
  frontendServiceChannelSchema,
} from "@anypal/plugin-host";
import { randomUUID } from "node:crypto";
import { BrowserWindow, ipcMain, dialog } from "electron";
import { writeFile } from "node:fs/promises";
import { z } from "zod";
import { startRunSchema } from "./schemas";
import type {
  PluginSlotRequest,
  PluginSlotSnapshot,
  SessionId,
} from "@anypal/contracts";
import type { PluginService } from "../plugins/plugin-service";
import { WORKSPACE_SHELL_OWNER } from "../plugins/embedded/workspace-modes";
import { WORKSPACE_MODE_SLOT } from "@anypal/contracts";
import type { ProjectAccess as ProjectService } from "../projects/project-client";
import type { ConversationService } from "../services/conversation-service";
import {
  conversationScope,
  conversationWorkspace,
} from "../services/conversation-workspace";
import type { ApprovalService } from "../tools/approval-service";
import type { ToolExecutor } from "@anypal/agent-host";
import type { WebPreviewService } from "../web-preview/web-preview-service";
import {
  commandSchema as webCommandSchema,
  rectangleSchema,
} from "../web-preview/policy";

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
        result: z.string().max(100_000).optional(),
      })
      .strict()
      .optional(),
    action: z
      .object({
        id: z.string().max(120),
        value: z.string().max(PLUGIN_UI_MAX_EXPLICIT_CHARS).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

class UiScopeUnavailableError extends Error {}

class HostPanelCancelledError extends Error {
  constructor() {
    super("Panel request cancelled");
    this.name = "AbortError";
  }
}

export function registerPluginUiIpc(
  plugins: PluginService,
  projects: ProjectService,
  conversations: ConversationService,
  approvals: ApprovalService,
  executor: ToolExecutor,
  composerStartGuard?: import("../plugin-surfaces/composer-start-journal").ComposerDraftStartGuard,
  webPages?: () => WebPreviewService,
  documents?: SandboxDocuments,
): (input: unknown) => Promise<import("@anypal/contracts").PluginUiView> {
  const composerCalls = new Map<string, AbortController>();
  const roleStarts = new Map<number, AbortController>();
  const roleRequest = (input: unknown) => {
    const request = requestSchema.parse(input);
    if (
      !request.projectId ||
      request.sessionId ||
      request.action ||
      request.tool ||
      request.toolCallId ||
      request.approvalId ||
      request.resource
    )
      throw new Error("Role tasks require a fresh project workbench request");
    const scopeId = conversationScope(projects, request.projectId);
    const descriptor = plugins
      .uiList(scopeId)
      .find((item) => item.id === request.id);
    if (
      descriptor?.slot !== "pal.ui.workbench" ||
      !descriptor.hostRenderer ||
      descriptor.conversationView?.placement !== "workbench" ||
      !descriptor.conversationView.roleTasks
    )
      throw new Error("Role task workbench unavailable");
    return {
      request: {
        id: request.id,
        projectId: scopeId,
        sessionId: "",
        locale: request.locale,
      },
      context: {
        projectId: scopeId,
        sessionId: "",
        runId: "user-interface",
      },
    };
  };
  ipcMain.handle("plugins:role-task-catalog", (event, input: unknown) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host renderer required");
    const { request, context } = roleRequest(input);
    return plugins.roleTaskCatalog(request, {
      ...context,
      signal: AbortSignal.timeout(5000),
    });
  });
  ipcMain.handle("plugins:role-task-start", async (event, raw: unknown) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host renderer required");
    const value = z
      .object({
        request: requestSchema,
        input: z.unknown(),
        draftBinding: z.unknown().optional(),
      })
      .strict()
      .parse(raw);
    const { request, context } = roleRequest(value.request);
    if (roleStarts.has(event.sender.id))
      throw new Error("Role task startup already pending");
    const controller = new AbortController();
    roleStarts.set(event.sender.id, controller);
    const destroyed = () => controller.abort(new Error("Host renderer closed"));
    event.sender.once("destroyed", destroyed);
    try {
      const execute = () =>
        plugins.startRoleTask(
          request,
          value.input as Parameters<PluginService["startRoleTask"]>[1],
          {
            ...context,
            signal: AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(30000),
            ]),
          },
        );
      if (value.draftBinding !== undefined) {
        if (!composerStartGuard)
          throw new Error("Composer startup guard unavailable");
        if (
          (value.input as { contextMode?: unknown })?.contextMode !== "compiled"
        )
          throw new Error("Composer drafts require compiled native context");
        return await composerStartGuard(
          event,
          value.draftBinding,
          request.projectId,
          request.id,
          execute,
        );
      }
      return await execute();
    } finally {
      event.sender.removeListener("destroyed", destroyed);
      if (roleStarts.get(event.sender.id) === controller)
        roleStarts.delete(event.sender.id);
    }
  });
  const composerCallKey = (sender: number, requestId: string) =>
    `${sender}:${requestId}`;
  ipcMain.handle("composer:cancel", (event, input: unknown) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host renderer required");
    composerCalls
      .get(composerCallKey(event.sender.id, z.string().uuid().parse(input)))
      ?.abort(new Error("Composer operation cancelled"));
  });
  ipcMain.handle("composer:list", (event, input: unknown) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host renderer required");
    return plugins.composerList(
      conversationScope(projects, z.string().min(1).max(200).parse(input)),
    );
  });
  ipcMain.handle("composer:call", async (event, input: unknown) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host renderer required");
    const value = z
      .object({
        projectId: z.string().min(1).max(200),
        sessionId: z.string().uuid().optional(),
        requestId: z.string().uuid().optional(),
        id: z.string().min(1).max(200),
        operation: z.enum(["search", "execute", "resolve", "submit"]),
        request: z
          .object({
            locale: z.string().max(30),
            query: z.string().max(1000000),
            selection: startRunSchema.shape.selection.optional(),
            attachmentIds: z.array(z.string().uuid()).max(8).optional(),
            contextMode: z.literal("compiled").optional(),
            contextInput: z.string().max(100000).optional(),
            cursor: z.string().max(200).optional(),
            resourceId: z.string().max(200).optional(),
            attachmentId: z.string().uuid().optional(),
            audio: z
              .object({
                mimeType: z.literal("audio/wav"),
                base64: z
                  .string()
                  .min(60)
                  .max(5_120_060)
                  .regex(/^[A-Za-z0-9+/]+={0,2}$/),
              })
              .strict()
              .optional(),
            audioSession: z
              .object({
                id: z.string().uuid(),
                operation: z.enum(["chunk", "close"]),
                sequence: z.number().int().min(0).max(1000).optional(),
              })
              .strict()
              .optional(),
            audioTask: z.enum(["transcribe", "polish"]).optional(),
          })
          .strict(),
      })
      .strict()
      .parse(input);
    const controller = new AbortController();
    const key = value.requestId
      ? composerCallKey(event.sender.id, value.requestId)
      : undefined;
    if (key && composerCalls.has(key))
      throw new Error("Duplicate composer request");
    if (key) composerCalls.set(key, controller);
    const destroyed = () => controller.abort(new Error("Host renderer closed"));
    event.sender.once("destroyed", destroyed);
    try {
      const scopeId = conversationScope(projects, value.projectId);
      if (value.sessionId) {
        const conversation = await conversations.get(
          value.sessionId as SessionId,
        );
        if (
          !conversation ||
          conversation.deletedAt ||
          conversation.projectId !== scopeId
        )
          throw new Error("Conversation unavailable in this project");
        if (conversation.scheduledSource?.workspace?.released)
          throw new Error(
            "Task workspace was released; this conversation cannot use its composer",
          );
      }
      const workspacePath = (
        await conversationWorkspace(
          projects,
          conversations,
          scopeId,
          value.sessionId,
        )
      ).path;
      const result = await plugins.composerCall(
        value.id,
        value.operation,
        value.request as import("@anypal/contracts").ComposerRequest,
        {
          projectId: scopeId,
          ...(workspacePath ? { workspacePath } : {}),
          sessionId: value.sessionId ?? "",
          runId: "composer",
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(
              value.request.audio || value.operation === "submit"
                ? 120000
                : 10000,
            ),
          ]),
        },
      );
      if (value.operation === "execute" && Array.isArray(result)) {
        const messages = result.filter(
          (edit): edit is { type: "appendMessage"; text: string } =>
            edit.type === "appendMessage",
        );
        if (messages.length > 1)
          throw new Error("A command may append one message at a time");
        if (messages.length) {
          if (!value.sessionId)
            throw new Error("Open a conversation before running this command");
          await conversations.appendUiMessage(
            value.sessionId as SessionId,
            scopeId,
            {
              id: randomUUID(),
              role: "assistant",
              content: messages[0]!.text,
              createdAt: new Date().toISOString(),
            },
          );
        }
      }
      if (value.operation === "submit" && result && "sessionId" in result) {
        const conversation = await conversations.get(
          result.sessionId as SessionId,
        );
        const owner = plugins
          .composerList(scopeId)
          .find((item) => item.id === value.id)?.owner;
        if (
          !conversation ||
          conversation.projectId !== scopeId ||
          conversation.scheduledSource?.owner !== owner ||
          conversation.run?.runId !== result.runId
        )
          throw new Error("Submission receipt ownership mismatch");
      }
      return result;
    } finally {
      if (key) composerCalls.delete(key);
      event.sender.removeListener("destroyed", destroyed);
    }
  });
  const uiScope = async (input: unknown) => {
    const value =
      typeof input === "string"
        ? { projectId: input }
        : z
            .object({
              projectId: z.string(),
              sessionId: z.string().uuid().optional(),
            })
            .strict()
            .parse(input);
    const projectId = conversationScope(projects, value.projectId);
    if (value.sessionId) {
      const conversation = await conversations.get(
        value.sessionId as SessionId,
      );
      if (
        !conversation ||
        conversation.deletedAt ||
        conversation.projectId !== projectId
      )
        throw new UiScopeUnavailableError(
          "Conversation unavailable in this project",
        );
    }
    return { projectId, sessionId: value.sessionId };
  };
  ipcMain.handle("plugins:ui-list", async (_event, input: unknown) => {
    try {
      const value = await uiScope(input);
      return plugins.uiList(value.projectId, value.sessionId);
    } catch (error) {
      // A project/conversation switch can invalidate an in-flight catalog read.
      // Return no descriptors rather than rejecting an expected stale read.
      if (error instanceof UiScopeUnavailableError) return [];
      throw error;
    }
  });
  ipcMain.handle("plugins:command-list", async (event, input: unknown) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host renderer required");
    const value = await uiScope(input);
    return plugins.commandList(value.projectId, value.sessionId);
  });
  ipcMain.handle("plugins:command-execute", async (event, input: unknown) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host renderer required");
    const value = z
      .object({
        id: z.string().min(1).max(100),
        projectId: z.string(),
        sessionId: z.string(),
      })
      .strict()
      .parse(input);
    const scopeId = conversationScope(projects, value.projectId);
    if (value.sessionId) {
      const conversation = await conversations.get(
        value.sessionId as SessionId,
      );
      if (
        !conversation ||
        conversation.deletedAt ||
        conversation.projectId !== scopeId
      )
        throw new Error("Conversation unavailable in this project");
    }
    await plugins.commandExecute(value.id, scopeId, value.sessionId);
  });
  registerNavigationIpc(plugins, uiScope, (event) => hostOnly(event));
  registerProviderIpc(plugins, uiScope, (event) => hostOnly(event));
  ipcMain.handle("plugins:workbenches", async (_event, input: unknown) => {
    const value = await uiScope(input);
    const scope = value.projectId;
    const scopes =
      scope === "independent"
        ? [scope, ...projects.snapshot().items.map((item) => item.id)]
        : [scope];
    const result = new Map<
      string,
      import("@anypal/contracts").PluginUiDescriptor & {
        scopeProjectId: string;
      }
    >();
    for (const scopeProjectId of scopes)
      for (const item of plugins.uiList(
        scopeProjectId,
        scopeProjectId === scope ? value.sessionId : undefined,
      )) {
        if (item.slot === "pal.ui.workbench" && !result.has(item.id))
          result.set(item.id, { ...item, scopeProjectId });
      }
    return [...result.values()];
  });
  ipcMain.handle("plugins:host-renderer", async (event, input: unknown) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host renderer required");
    const { id, projectId } = z
      .object({
        id: z.string().min(1).max(200),
        projectId: z.string().min(1).max(200),
      })
      .strict()
      .parse(input);
    const scopeId = conversationScope(projects, projectId);
    const descriptor = plugins.uiList(scopeId).find((item) => item.id === id);
    if (
      !descriptor ||
      ![
        "pal.ui.panel",
        "pal.ui.workbench",
        "pal.tool.result",
        "pal.tool.approval",
        "pal.conversation.before-composer",
        "pal.conversation.header",
      ].includes(descriptor.slot) ||
      !descriptor.hostRenderer
    )
      throw new Error("Host renderer unavailable");
    return plugins.hostRenderer(
      descriptor.owner,
      scopeId,
      descriptor.hostRenderer,
    );
  });
  const bindUiRequest = async (
    input: unknown,
    signal?: AbortSignal,
    timeoutMs = 5000,
  ) => {
    assertUiRequestTransport(input);
    const request = requestSchema.parse(input);
    if (request.projectId !== undefined) {
      const scopeId = conversationScope(projects, request.projectId);
      const contribution = plugins
        .uiList(scopeId)
        .find((item) => item.id === request.id);
      const configuration = contribution?.slot === "pal.composer.environment";
      const projectPanel =
        contribution?.slot === "pal.ui.panel" &&
        contribution.scope === "project";
      const projectExtension =
        contribution &&
        ((contribution.slot === "pal.conversation.before-composer" &&
          contribution.scope === "project") ||
          [
            "pal.sidebar.footer.action",
            "pal.settings.general.item",
            "pal.settings.theme.item",
            "pal.conversation.welcome.hero",
            "pal.conversation.welcome.context",
            "pal.conversation.welcome.body",
            "pal.conversation.composer.dock",
            "pal.window.overlay",
          ].includes(contribution.slot));
      const projectComposer =
        contribution?.slot === "pal.conversation.composer" &&
        !!contribution.audioInput;
      const conversationView =
        contribution?.slot === "pal.ui.workbench" &&
        !!contribution.conversationView &&
        !!contribution.hostRenderer;
      if (
        (!configuration &&
          !projectPanel &&
          !projectExtension &&
          !projectComposer &&
          contribution?.slot !== "pal.ui.workbench") ||
        (request.sessionId &&
          !conversationView &&
          !projectPanel &&
          !projectExtension) ||
        request.tool ||
        request.toolCallId ||
        request.approvalId
      )
        throw new Error("Invalid project workbench request");
      if (request.sessionId) {
        const conversation = await conversations.get(
          request.sessionId as SessionId,
        );
        if (
          !conversation ||
          conversation.deletedAt ||
          conversation.projectId !== scopeId
        )
          throw new Error("Conversation unavailable in this project");
      }
      const workspacePath = projectPanel
        ? await plugins.configurationDirectory(scopeId, request.sessionId)
        : (
            await conversationWorkspace(
              projects,
              conversations,
              scopeId,
              request.sessionId || undefined,
            )
          ).path;
      return {
        request: request as import("@anypal/contracts").PluginUiRequest,
        context: {
          sessionId: request.sessionId,
          projectId: scopeId,
          ...(workspacePath ? { workspacePath } : {}),
          runId: "user-interface",
          signal: AbortSignal.any([
            AbortSignal.timeout(timeoutMs),
            ...(signal ? [signal] : []),
          ]),
        },
      };
    }
    const conversation = await conversations.get(
      request.sessionId as SessionId,
    );
    if (!conversation || conversation.deletedAt)
      throw new Error("Conversation unavailable");
    const scopeId = conversationScope(projects, conversation.projectId);
    const contribution = plugins
      .uiList(scopeId)
      .find((item) => item.id === request.id);
    if (
      contribution?.slot === "pal.ui.workbench" &&
      contribution.conversationView
    ) {
      if (
        !contribution.hostRenderer ||
        request.tool ||
        request.toolCallId ||
        request.approvalId
      )
        throw new Error("Invalid conversation view request");
    } else if (contribution?.slot === "pal.ui.workbench") {
      const source = conversation.scheduledSource;
      if (
        !conversation.delegateExecution ||
        conversation.delegationSource ||
        source?.owner !== contribution.owner ||
        source.workbenchId !== contribution.id ||
        source.projectId !== scopeId ||
        request.tool ||
        request.toolCallId ||
        request.approvalId
      )
        throw new Error("Invalid task conversation workbench request");
      request.resource = source.taskId;
    }
    if (
      request.toolCallId ||
      request.approvalId ||
      contribution?.slot === "pal.tool.result" ||
      contribution?.slot === "pal.tool.approval"
    )
      throw new Error("Tool presentation requires unified slots");
    return {
      request: request as import("@anypal/contracts").PluginUiRequest,
      context: {
        sessionId: conversation.id,
        projectId: scopeId,
        ...(!conversation.scheduledSource?.workspace?.released
          ? {
              workspacePath: (
                await conversationWorkspace(
                  projects,
                  conversations,
                  scopeId,
                  conversation.id,
                )
              ).path,
            }
          : {}),
        runId: "user-interface",
        signal: AbortSignal.any([
          AbortSignal.timeout(timeoutMs),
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
      request: import("@anypal/contracts").PluginUiRequest;
      owner: string;
      projectId: string;
      workspacePath?: string;
      controller: AbortController;
      active: boolean;
      terminal?: HostPanelTerminal;
      lifetime: AbortController;
    }
  >();
  const hostPanelTerminals = new HostPanelTerminals();
  const frontendServices = new FrontendServiceBroker();
  const closeHostPanel = (token: string) => {
    const panel = hostPanels.get(token);
    if (!panel) return;
    frontendServices.revoke(panel);
    hostPanels.delete(token);
    documents?.release(token);
    try {
      webPages?.().containers.release(token);
    } finally {
      try {
        panel.terminal?.close();
      } finally {
        const reason = new HostPanelCancelledError();
        panel.lifetime.abort(reason);
        panel.controller.abort(reason);
      }
    }
  };
  const hostPanelWindows = new WeakSet<Electron.WebContents>();
  const hostOnly = (event: Electron.IpcMainInvokeEvent) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host renderer required");
  };
  const toolSlots = new ToolSlotService(
    plugins,
    projects,
    conversations,
    approvals,
    executor,
  );
  const workspaceSlots = new Map<
    number,
    { scope: string; controller: AbortController }
  >();
  const workspaceSlotWindows = new WeakSet<Electron.WebContents>();
  ipcMain.handle("plugins:workspace-slot-call", async (event, raw: unknown) => {
    hostOnly(event);
    const value = z
      .object({
        projectId: z.string().min(1).max(80),
        sessionId: z.string().uuid().optional(),
        locale: z.string().max(30),
        request: slotRequestSchema,
      })
      .strict()
      .parse(raw);
    const scope = "application";
    let binding = workspaceSlots.get(event.sender.id);
    if (value.request.operation === "mount" && binding?.scope !== scope) {
      binding?.controller.abort();
      binding = { scope, controller: new AbortController() };
      workspaceSlots.set(event.sender.id, binding);
    }
    if (!binding || binding.scope !== scope) {
      if (value.request.operation === "dispose") return null;
      throw new Error("Workspace mode scope changed");
    }
    if (!workspaceSlotWindows.has(event.sender)) {
      workspaceSlotWindows.add(event.sender);
      const senderId = event.sender.id;
      const close = () => {
        workspaceSlots.get(senderId)?.controller.abort();
        workspaceSlots.delete(senderId);
      };
      event.sender.once("destroyed", close);
      event.sender.on(
        "did-start-navigation",
        (_event, _url, _inPlace, mainFrame) => {
          if (mainFrame) close();
        },
      );
    }
    const context = { locale: value.locale };
    let input = value.request;
    if (input.operation === "mount") {
      if (input.slot !== WORKSPACE_MODE_SLOT)
        throw new Error("Workspace mode slot mismatch");
      input = { ...input, context };
    } else if (input.operation === "update") input = { ...input, context };
    const lifetime = binding.controller.signal;
    const call = (request: PluginSlotRequest, readOnly = false) =>
      plugins.slotCall(
        `workspace:${event.sender.id}`,
        WORKSPACE_SHELL_OWNER,
        request,
        { sessionId: "", runId: "", signal: lifetime },
        { id: WORKSPACE_MODE_SLOT, sessionId: "", locale: value.locale },
        { readOnly },
      );
    if (input.operation === "invoke") {
      const invocation = input;
      const snapshot = (await call({
        operation: "snapshot",
        mount: invocation.mount,
      })) as PluginSlotSnapshot;
      const contribution = snapshot.contributions.find(
        (item) => item.handle === invocation.handle,
      );
      return call(
        invocation,
        contribution?.content.resolveConversation === invocation.command,
      );
    }
    return call(input);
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
    return toolSlots.open(event.sender.id, binding);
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
      return toolSlots.callTransport(
        event.sender.id,
        z.string().uuid().parse(token),
        input,
      );
    },
  );
  ipcMain.handle("plugins:host-panel-open", async (event, raw: unknown) => {
    hostOnly(event);
    if (!hostPanelWindows.has(event.sender)) {
      hostPanelWindows.add(event.sender);
      const senderId = event.sender.id;
      const closeOwned = () => {
        for (const [token, panel] of hostPanels)
          if (panel.sender === senderId) closeHostPanel(token);
      };
      event.sender.once("destroyed", closeOwned);
      event.sender.on(
        "did-start-navigation",
        (_event, _url, _inPlace, mainFrame) => {
          if (mainFrame) closeOwned();
        },
      );
    }
    const request = requestSchema.parse(raw);
    if (
      request.action ||
      request.tool ||
      request.toolCallId ||
      request.approvalId
    )
      throw new Error("Invalid host panel request");
    const conversation = request.sessionId
      ? await conversations.get(request.sessionId as SessionId)
      : null;
    const projectId = request.projectId ?? conversation?.projectId;
    if (
      !projectId ||
      (request.sessionId &&
        (!conversation ||
          conversation.deletedAt ||
          conversation.projectId !== projectId))
    )
      throw new Error("Conversation unavailable");
    conversationScope(projects, projectId);
    const descriptor = plugins
      .uiList(projectId, request.sessionId)
      .find((item) => item.id === request.id);
    if (
      !descriptor ||
      !["pal.ui.panel", "pal.ui.workbench", "pal.conversation.header"].includes(
        descriptor.slot,
      ) ||
      !descriptor.hostRenderer
    )
      throw new Error("Host panel unavailable");
    if (request.presentation && !descriptor.messagePresentation)
      throw new Error("Message presentation unavailable");
    await plugins.hostRenderer(
      descriptor.owner,
      projectId,
      descriptor.hostRenderer,
    );
    const controller = new AbortController();
    const workspacePath = await plugins.configurationDirectory(
      projectId,
      request.sessionId,
    );
    const bound: import("@anypal/contracts").PluginUiRequest = {
      id: request.id,
      sessionId: request.sessionId,
      locale: request.locale,
      projectId,
      ...(request.resource ? { resource: request.resource } : {}),
      ...(request.presentation ? { presentation: request.presentation } : {}),
    };
    const context = {
      projectId,
      sessionId: request.sessionId,
      ...(workspacePath ? { workspacePath } : {}),
      runId: "user-interface",
      signal: controller.signal,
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
    let view: import("@anypal/contracts").PluginUiView;
    try {
      view = await plugins.uiRequest(bound, {
        ...context,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
      });
      if (lease)
        terminal = lease.bind(
          plugins.bindTerminal(bound, {
            ...context,
            signal: lifetime.signal,
          }),
        );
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
          assert: () => {
            const current = plugins
              .uiList(projectId, bound.sessionId)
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
      slot: descriptor.slot === "pal.ui.workbench" ? "workbench" : "panel",
      projectId,
      workspacePath,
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
          "web-command",
          "web-layout",
          "web-capture",
          "settings-open",
          "conversation-open",
          "snapshot",
          "action",
          "read-asset",
          "save-file",
          "pal.command.execute",
          "pal.command.isAvailable",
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
    // A revocation can broadcast before the renderer unmounts its presenter.
    // Its last read clears the old view; all other closed-panel commands fail.
    if (
      !panel &&
      operation === "pal.command.execute" &&
      z
        .object({
          id: z.literal("pal.host.interaction.list"),
          input: z.unknown(),
        })
        .strict()
        .safeParse(input).success
    )
      return [];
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
      closeHostPanel(token);
      return;
    }
    if (operation === "suspend") {
      panel.active = false;
      webPages?.().containers.suspend(token, false);
      panel.controller.abort(new HostPanelCancelledError());
      return;
    }
    if (operation === "resume") {
      if (panel.active) return;
      panel.controller = new AbortController();
      panel.active = true;
      webPages?.().containers.suspend(token, true);
      return;
    }
    if (!panel.active && operation !== "terminal-attach")
      throw new Error("Host panel inactive");
    const descriptor = plugins
      .uiList(panel.projectId, panel.request.sessionId)
      .find(
        (item) => item.id === panel.request.id && item.owner === panel.owner,
      );
    if (!descriptor?.hostRenderer) throw new Error("Host panel unavailable");
    if (panel.request.presentation && !descriptor.messagePresentation)
      throw new Error("Message presentation unavailable");
    if (operation.startsWith("services.")) {
      const source = {
        key: panel,
        signal: AbortSignal.any([
          panel.controller.signal,
          plugins.resourceSignal(panel.owner),
        ]),
        scope: {
          ...(panel.projectId ? { projectId: panel.projectId } : {}),
          ...(panel.request.sessionId
            ? { sessionId: panel.request.sessionId }
            : {}),
        },
        handle: (alias: string) =>
          plugins.cloneServiceHandle(
            panel.owner,
            alias,
            panel.projectId || undefined,
          ),
      };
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
      frontendServices.close(source, id);
      return;
    }
    const signal = AbortSignal.any([
      panel.controller.signal,
      AbortSignal.timeout(
        operation === "pal.command.execute"
          ? (descriptor.commandLimits?.timeoutMs ?? 150000)
          : operation === "providers"
            ? 150000
            : (descriptor.actionLimits?.timeoutMs ?? 5000),
      ),
    ]);
    const context = {
      projectId: panel.projectId,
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
      return plugins.uiRequest(
        {
          ...panel.request,
          action: {
            id: action.id,
            ...(action.value === undefined ? {} : { value: action.value }),
          },
        },
        context,
      );
    }
    if (operation === "read-asset") {
      const path = z.string().min(1).max(1024).parse(input);
      const asset = await plugins.hostRendererAsset(
        panel.owner,
        panel.projectId,
        descriptor.hostRenderer,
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
      const conversation = await conversations.get(sessionId as SessionId);
      if (!conversation || conversation.deletedAt)
        throw new Error("Conversation unavailable");
      if (
        conversation.projectId !== panel.projectId &&
        (descriptor.slot !== "pal.ui.workbench" ||
          !plugins.canSchedule(
            panel.owner,
            conversation.projectId === "independent"
              ? panel.projectId
              : conversation.projectId,
          ) ||
          (conversation.projectId !== "independent" &&
            !plugins
              .uiList(conversation.projectId, conversation.id)
              .some(
                (item) =>
                  item.id === panel.request.id && item.owner === panel.owner,
              )))
      )
        throw new Error("Conversation outside panel scope");
      event.sender.send("surfaces:open-conversation", {
        projectId: conversation.projectId,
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
      return panel.terminal.attach((value) => {
        if (!event.sender.isDestroyed() && hostPanels.get(token) === panel)
          event.sender.send("plugins:host-panel-terminal", { token, ...value });
      });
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
    if (operation === "pal.command.isAvailable") {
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
    if (operation === "pal.command.execute") {
      const call = z
        .object({ id: z.string().max(120), input: z.unknown() })
        .strict()
        .parse(input);
      if (isPublicCommand(call.id))
        return plugins.publicCall(
          plugins.publicSource(
            panel.owner,
            { ...context, signal: panel.controller.signal },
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
      const result = await plugins.uiCommand(
        panel.request,
        context,
        call.id,
        call.input,
      );
      signal.throwIfAborted();
      return result;
    }
    if (JSON.stringify(input).length > 2_100_000)
      throw new Error("Slot request too large");
    return plugins.slotCall(
      `host:${token}`,
      panel.owner,
      slotRequestSchema.parse(input),
      { ...context, signal: panel.controller.signal },
      panel.request,
    );
  };
  ipcMain.handle(
    "plugins:host-panel-call",
    async (event, raw: unknown): Promise<HostPanelReply> => {
      try {
        return { status: "ok", value: await callHostPanel(event, raw) };
      } catch (error) {
        if (error instanceof HostPanelCancelledError)
          return { status: "cancelled" };
        throw error;
      }
    },
  );
  ipcMain.handle("public:list", (event) => {
    hostOnly(event);
    return plugins.publicCapabilities.list(
      BrowserWindow.fromWebContents(event.sender)!,
    );
  });
  ipcMain.handle("public:respond", (event, raw: unknown) => {
    hostOnly(event);
    const v = z
      .object({
        id: z.string().max(200),
        value: z.union([z.boolean(), z.string().max(4000), z.null()]),
      })
      .strict()
      .parse(raw);
    plugins.publicCapabilities.respond(
      BrowserWindow.fromWebContents(event.sender)!,
      v.id,
      v.value,
    );
  });
  ipcMain.handle("public:action", (event, raw: unknown) => {
    hostOnly(event);
    const v = z
      .object({ id: z.string().max(200), action: z.string().max(100) })
      .strict()
      .parse(raw);
    return plugins.publicCapabilities.action(
      BrowserWindow.fromWebContents(event.sender)!,
      v.id,
      v.action,
    );
  });
  ipcMain.handle("public:tasks", (event) => {
    hostOnly(event);
    return plugins.taskSnapshots();
  });
  ipcMain.handle("public:task-result", (event, id: unknown) => {
    hostOnly(event);
    return plugins.taskResult(z.string().min(1).max(200).parse(id));
  });
  ipcMain.handle("public:task-cancel", (event, id: unknown) => {
    hostOnly(event);
    plugins.cancelTask(z.string().max(200).parse(id));
  });
  ipcMain.handle("public:task-dismiss", (event, id: unknown) => {
    hostOnly(event);
    plugins.dismissTask(z.string().max(200).parse(id));
  });
  ipcMain.handle("pal.ui.command.execute", async (event, raw: unknown) => {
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
    const signal = AbortSignal.any([
      plugins.publicCapabilities.accountSignal,
      plugins.publicCapabilities.windowSignal(window),
    ]);
    const bound = await bindUiRequest(value.request, signal, 150000);
    return plugins.uiCommand(
      bound.request,
      bound.context,
      value.id,
      value.input,
    );
  });
  ipcMain.handle("plugins:ui-request", (_event, input: unknown) =>
    requestUi(input),
  );
  ipcMain.handle("plugins:ui-unmount", async (event, input: unknown) => {
    hostOnly(event);
    const bound = await bindUiRequest(input);
    if (!bound.request.mountId || bound.request.action)
      throw new Error("Mounted UI request required");
    await plugins.uiUnmount(bound.request, bound.context);
  });
  plugins.onUiChanged((event) => {
    for (const [token, panel] of hostPanels) {
      if (event.owner && event.owner !== panel.owner) continue;
      if (
        !plugins
          .uiList(panel.projectId, panel.request.sessionId)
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
  return requestUi;
}
