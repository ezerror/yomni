import { randomUUID } from "node:crypto";
import { BrowserWindow, ipcMain } from "electron";
import { z } from "zod";
import { startRunSchema } from "./schemas";
import type { SessionId } from "@modera/contracts";
import type { PluginService } from "../plugins/plugin-service";
import type { ProjectService } from "../projects/project-service";
import type { ConversationService } from "../services/conversation-service";
import type { ApprovalService } from "../tools/approval-service";
import type { ToolExecutor } from "@modera/agent-host";
import { toolUiState } from "./tool-ui-state";

const requestSchema = z
  .object({
    id: z.string().min(1).max(200),
    resource: z.string().max(4000).optional(),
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
        value: z.string().max(2000000).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export function registerPluginUiIpc(
  plugins: PluginService,
  projects: ProjectService,
  conversations: ConversationService,
  approvals: ApprovalService,
  executor: ToolExecutor,
  composerStartGuard?: import("../plugin-surfaces/composer-start-journal").ComposerDraftStartGuard,
): (input: unknown) => Promise<import("@modera/contracts").PluginUiView> {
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
    const project = projects.get(request.projectId);
    const descriptor = plugins
      .uiList(project.id)
      .find((item) => item.id === request.id);
    if (
      descriptor?.slot !== "workbench" ||
      !descriptor.frontend ||
      descriptor.conversationView?.placement !== "workbench" ||
      !descriptor.conversationView.roleTasks
    )
      throw new Error("Role task workbench unavailable");
    return {
      request: {
        id: request.id,
        projectId: project.id,
        sessionId: "",
        locale: request.locale,
      },
      context: {
        projectId: project.id,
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
      projects.get(z.string().min(1).max(200).parse(input)).id,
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
      const project = projects.get(value.projectId);
      let taskWorkspacePath: string | undefined;
      if (value.sessionId) {
        const conversation = await conversations.get(
          value.sessionId as SessionId,
        );
        if (
          !conversation ||
          conversation.deletedAt ||
          conversation.projectId !== project.id
        )
          throw new Error("Conversation unavailable in this project");
        if (conversation.scheduledSource?.workspace?.released)
          throw new Error(
            "Task workspace was released; this conversation cannot use its composer",
          );
        taskWorkspacePath = conversation.scheduledSource?.workspace?.path;
      }
      const workspacePath =
        taskWorkspacePath ??
        projects.workspacePath(project.id, value.sessionId);
      const result = await plugins.composerCall(
        value.id,
        value.operation,
        value.request as import("@modera/contracts").ComposerRequest,
        {
          projectId: project.id,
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
      if (value.operation === "submit" && result && "sessionId" in result) {
        const conversation = await conversations.get(
          result.sessionId as SessionId,
        );
        const owner = plugins
          .composerList(project.id)
          .find((item) => item.id === value.id)?.owner;
        if (
          !conversation ||
          conversation.projectId !== project.id ||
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
    const projectId = projects.get(value.projectId).id;
    if (value.sessionId) {
      const conversation = await conversations.get(
        value.sessionId as SessionId,
      );
      if (
        !conversation ||
        conversation.deletedAt ||
        conversation.projectId !== projectId
      )
        throw new Error("Conversation unavailable in this project");
    }
    return { projectId, sessionId: value.sessionId };
  };
  ipcMain.handle("plugins:ui-list", async (_event, input: unknown) => {
    const value = await uiScope(input);
    return plugins.uiList(value.projectId, value.sessionId);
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
    const project = projects.get(value.projectId);
    if (value.sessionId) {
      const conversation = await conversations.get(
        value.sessionId as SessionId,
      );
      if (
        !conversation ||
        conversation.deletedAt ||
        conversation.projectId !== project.id
      )
        throw new Error("Conversation unavailable in this project");
    }
    await plugins.commandExecute(value.id, project.id, value.sessionId);
  });
  ipcMain.handle("plugins:workbenches", async (_event, input: unknown) => {
    const value = await uiScope(input);
    const scope = value.projectId;
    const scopes =
      scope === "independent"
        ? [scope, ...projects.snapshot().items.map((item) => item.id)]
        : [scope];
    const result = new Map<
      string,
      import("@modera/contracts").PluginUiDescriptor & {
        scopeProjectId: string;
      }
    >();
    for (const scopeProjectId of scopes)
      for (const item of plugins.uiList(
        scopeProjectId,
        scopeProjectId === scope ? value.sessionId : undefined,
      )) {
        if (item.slot === "workbench" && !result.has(item.id))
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
    const project = projects.get(projectId);
    const descriptor = plugins
      .uiList(project.id)
      .find((item) => item.id === id);
    if (
      !descriptor ||
      ![
        "panel",
        "tool.result",
        "tool.approval",
        "conversation.before-composer",
      ].includes(descriptor.slot) ||
      !descriptor.hostRenderer
    )
      throw new Error("Host renderer unavailable");
    return plugins.hostRenderer(
      descriptor.owner,
      project.id,
      descriptor.hostRenderer,
    );
  });
  const requestUi = async (input: unknown, signal?: AbortSignal) => {
    if (JSON.stringify(input).length > 2_100_000)
      throw new Error("UI request too large");
    const request = requestSchema.parse(input);
    if (request.projectId !== undefined) {
      const project = projects.get(request.projectId);
      const contribution = plugins
        .uiList(project.id)
        .find((item) => item.id === request.id);
      const configuration = contribution?.slot === "composer.environment";
      const projectPanel =
        contribution?.slot === "panel" && contribution.scope === "project";
      const hostOverlay =
        contribution?.slot === "window.overlay" &&
        plugins
          .list(project.id)
          .plugins.some(
            (item) =>
              item.manifest.id === contribution.owner &&
              item.granted &&
              item.effectiveEnabled &&
              !!item.manifest.hostInjection &&
              item.manifest.permissions.includes("host.inject"),
          );
      const projectComposer =
        contribution?.slot === "conversation.composer" &&
        !!contribution.audioInput;
      const conversationView =
        contribution?.slot === "workbench" &&
        !!contribution.conversationView &&
        !!contribution.frontend;
      if (
        (!configuration &&
          !projectPanel &&
          !hostOverlay &&
          !projectComposer &&
          contribution?.slot !== "workbench") ||
        (request.sessionId && !conversationView && !projectPanel) ||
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
          conversation.projectId !== project.id
        )
          throw new Error("Conversation unavailable in this project");
      }
      const workspacePath = projectPanel
        ? await plugins.configurationDirectory(project.id, request.sessionId)
        : projects.workspacePath(project.id);
      return plugins.uiRequest(
        request as import("@modera/contracts").PluginUiRequest,
        {
          sessionId: request.sessionId,
          projectId: project.id,
          ...(workspacePath ? { workspacePath } : {}),
          runId: "user-interface",
          signal: AbortSignal.any([
            AbortSignal.timeout(5000),
            ...(signal ? [signal] : []),
          ]),
        },
      );
    }
    const conversation = await conversations.get(
      request.sessionId as SessionId,
    );
    if (!conversation || conversation.deletedAt)
      throw new Error("Conversation unavailable");
    const project = projects.get(conversation.projectId);
    const contribution = plugins
      .uiList(project.id)
      .find((item) => item.id === request.id);
    if (contribution?.slot === "workbench" && contribution.conversationView) {
      if (
        !contribution.frontend ||
        request.tool ||
        request.toolCallId ||
        request.approvalId
      )
        throw new Error("Invalid conversation view request");
    } else if (contribution?.slot === "workbench") {
      const source = conversation.scheduledSource;
      if (
        !conversation.delegateExecution ||
        conversation.delegationSource ||
        source?.owner !== contribution.owner ||
        source.workbenchId !== contribution.id ||
        source.projectId !== project.id ||
        request.tool ||
        request.toolCallId ||
        request.approvalId
      )
        throw new Error("Invalid task conversation workbench request");
      request.resource = source.taskId;
    }
    if (contribution?.slot === "tool.result") {
      if (!request.toolCallId)
        throw new Error("Tool renderer requires a tool call ID");
      const active = executor.activeCall(conversation.id, request.toolCallId);
      const completed = executor.completedCall(
        conversation.id,
        request.toolCallId,
      );
      const call =
        active ??
        completed?.call ??
        conversation.messages
          .flatMap((message) => message.toolCalls ?? [])
          .find((item) => item.id === request.toolCallId);
      const result =
        conversation.messages.find(
          (message) =>
            message.role === "tool" &&
            message.toolCallId === request.toolCallId,
        ) ?? completed;
      if (!call) {
        if (request.action)
          throw new Error("Tool action unavailable before execution");
        return toolUiState(undefined, request.locale)!;
      }
      if (!contribution.toolNames?.includes(call.name))
        throw new Error("Tool renderer does not own this call");
      if (!active && !result && request.action)
        throw new Error("Tool action unavailable before execution");
      if (!active && result) {
        const state = toolUiState(result.content, request.locale);
        if (state) {
          if (request.action)
            throw new Error("Tool action unavailable after failure");
          return state;
        }
      }
      request.tool = {
        name: call.name,
        input: call.input,
        ...(!active && result ? { result: result.content } : {}),
      };
    }
    if (contribution?.slot === "tool.approval" || request.approvalId) {
      if (contribution?.slot !== "tool.approval" || request.action)
        throw new Error("Invalid approval renderer request");
      const pending = approvals
        .list()
        .find(
          (item) =>
            item.id === request.approvalId &&
            item.sessionId === conversation.id,
        );
      if (!pending) throw new Error("Approval no longer pending");
      // Approval content always uses the pending host call, never renderer-supplied arguments.
      request.tool = {
        name: pending.call.name,
        input: pending.call.input,
        ...(pending.call.approvalPreview !== undefined
          ? { result: JSON.stringify(pending.call.approvalPreview) }
          : {}),
      };
    }
    return plugins.uiRequest(
      request as import("@modera/contracts").PluginUiRequest,
      {
        sessionId: conversation.id,
        projectId: project.id,
        ...(!conversation.scheduledSource?.workspace?.released
          ? {
              workspacePath:
                conversation.scheduledSource?.workspace?.path ??
                (project.id !== "independent"
                  ? projects.workspacePath(project.id)!
                  : await projects.ensureWorkspace(
                      project.id,
                      await conversations.workspaceSession(
                        conversation.id,
                        project.id,
                      ),
                    )),
            }
          : {}),
        runId: "user-interface",
        signal: AbortSignal.any([
          AbortSignal.timeout(5000),
          ...(signal ? [signal] : []),
        ]),
      },
    );
  };
  const hostPanels = new Map<
    string,
    {
      sender: number;
      request: import("@modera/contracts").PluginUiRequest;
      owner: string;
      projectId: string;
      workspacePath?: string;
      controller: AbortController;
      active: boolean;
      tickets: Map<
        string,
        { slot: string; id: string; input: unknown; expires: number }
      >;
    }
  >();
  const hostOnly = (event: Electron.IpcMainInvokeEvent) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host renderer required");
  };
  ipcMain.handle("plugins:host-panel-open", async (event, raw: unknown) => {
    hostOnly(event);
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
    projects.get(projectId);
    const descriptor = plugins
      .uiList(projectId, request.sessionId)
      .find((item) => item.id === request.id);
    if (descriptor?.slot !== "panel" || !descriptor.hostRenderer)
      throw new Error("Host panel unavailable");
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
    const bound: import("@modera/contracts").PluginUiRequest = {
      id: request.id,
      sessionId: request.sessionId,
      locale: request.locale,
      projectId,
      ...(request.resource ? { resource: request.resource } : {}),
    };
    const context = {
      projectId,
      sessionId: request.sessionId,
      ...(workspacePath ? { workspacePath } : {}),
      runId: "user-interface",
      signal: controller.signal,
    };
    const view = await plugins.uiRequest(bound, {
      ...context,
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
    });
    const token = randomUUID();
    hostPanels.set(token, {
      sender: event.sender.id,
      request: bound,
      owner: descriptor.owner,
      projectId,
      ...(workspacePath ? { workspacePath } : {}),
      controller,
      active: true,
      tickets: new Map(),
    });
    event.sender.once("destroyed", () => {
      hostPanels.get(token)?.controller.abort();
      hostPanels.delete(token);
    });
    return { token, projectId, workspacePath, view };
  });
  ipcMain.handle("plugins:host-panel-call", async (event, raw: unknown) => {
    hostOnly(event);
    const { token, operation, input } = z
      .object({
        token: z.string().uuid(),
        operation: z.enum([
          "command",
          "items",
          "execute",
          "suspend",
          "resume",
          "close",
        ]),
        input: z.unknown().optional(),
      })
      .strict()
      .parse(raw);
    const panel = hostPanels.get(token);
    if (!panel || panel.sender !== event.sender.id)
      throw new Error("Host panel closed");
    if (operation === "close") {
      panel.controller.abort();
      hostPanels.delete(token);
      return;
    }
    if (operation === "suspend") {
      panel.active = false;
      panel.controller.abort();
      panel.tickets.clear();
      return;
    }
    if (operation === "resume") {
      panel.controller = new AbortController();
      panel.active = true;
      return;
    }
    if (!panel.active) throw new Error("Host panel inactive");
    const descriptor = plugins
      .uiList(panel.projectId, panel.request.sessionId)
      .find(
        (item) => item.id === panel.request.id && item.owner === panel.owner,
      );
    if (!descriptor?.hostRenderer) throw new Error("Host panel unavailable");
    const signal = AbortSignal.any([
      panel.controller.signal,
      AbortSignal.timeout(5000),
    ]);
    const context = {
      projectId: panel.projectId,
      sessionId: panel.request.sessionId,
      ...(panel.workspacePath ? { workspacePath: panel.workspacePath } : {}),
      runId: "user-interface",
      signal,
    };
    if (operation === "command") {
      const call = z
        .object({ id: z.string().max(120), input: z.unknown() })
        .strict()
        .parse(input);
      if (!descriptor.commands?.includes(call.id))
        throw new Error("Command not admitted by this panel");
      const value = JSON.stringify(call.input);
      if (
        value === undefined ||
        value.length > (descriptor.actionLimits?.maxValueChars ?? 4000)
      )
        throw new Error("Command input too large");
      const view = await plugins.uiRequest(
        { ...panel.request, action: { id: call.id, value } },
        context,
      );
      signal.throwIfAborted();
      return (view.data as { commandResult: unknown }).commandResult;
    }
    if (operation === "items") {
      if (JSON.stringify(input).length > 8192)
        throw new Error("Menu context too large");
      const query = z
        .object({ slot: z.string().max(120), context: z.record(z.unknown()) })
        .strict()
        .parse(input);
      const items = plugins.menuSlotItems(
        panel.owner,
        query.slot,
        query.context,
        panel.projectId,
      );
      if (items.length > 2000) throw new Error("Too many menu contributions");
      panel.tickets.clear();
      return items.map((item) => {
        const ticket = randomUUID();
        panel.tickets.set(ticket, {
          slot: query.slot,
          id: item.id,
          input: structuredClone(query.context),
          expires: Date.now() + 60000,
        });
        return { ticket, title: item.title, owner: item.owner };
      });
    }
    const ticket = z.string().uuid().parse(input);
    const target = panel.tickets.get(ticket);
    panel.tickets.delete(ticket);
    if (!target || target.expires < Date.now())
      throw new Error("Menu target expired");
    const result = await plugins.executeMenuSlot(
      panel.owner,
      target.slot,
      target.id,
      target.input,
      context,
      panel.request,
    );
    signal.throwIfAborted();
    return result;
  });
  ipcMain.handle("plugins:ui-request", (_event, input: unknown) =>
    requestUi(input),
  );
  plugins.onUiChanged((event) => {
    for (const window of BrowserWindow.getAllWindows())
      if (!window.isDestroyed())
        window.webContents.send("plugins:ui-changed", event);
  });
  return requestUi;
}
