import { registerPanelMenu } from "./panel-menu";
import { BrowserWindow, ipcMain } from "electron";
import { z } from "zod";
import { SurfaceService } from "./surface-service";
import { MAX_ATTACHMENT_BYTES } from "../extensions/attachment-service";
import { composerWorkbenchCallSchema } from "./composer-workbench-policy";
import { composerDraftBindingSchema } from "./composer-draft-binding-policy";
import {
  actionSchema,
  boundsSchema,
  resizeGuideSchema,
  surfaceRequestSchema,
  settingsRequestSchema,
  stageStateSchema,
  conversationViewStateSchema,
} from "./policy";
export function registerSurfaces(service: SurfaceService): void {
  registerPanelMenu();
  ipcMain.handle("frontend:set-theme", (event, value: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    service.setTheme(
      event.sender,
      z.enum(["system", "light", "dark"]).parse(value),
    );
  });
  ipcMain.handle("frontend:list-models", (event) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    return service.listModels(event.sender);
  });
  ipcMain.handle("frontend:pick-workspace-directory", (event) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    return service.pickWorkspaceDirectory(event.sender);
  });
  ipcMain.handle("frontend:focus-composer-draft", (event, value: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    const input = z
      .object({
        workspaceKey: z.string().min(1).max(200),
        draftId: z.string().uuid(),
        revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
      })
      .strict()
      .parse(value);
    return service.focusComposerDraft(event.sender, input);
  });
  ipcMain.handle(
    "surfaces:rebind-conversation",
    (event, id: unknown, sessionId: unknown) =>
      service.rebindConversation(
        parent(event),
        z.string().uuid().parse(id),
        z.union([z.literal(""), z.string().uuid()]).parse(sessionId),
      ),
  );
  ipcMain.handle("frontend:request-conversation", (event, value: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    const input = z
      .object({
        workspaceKey: z.string().min(1).max(200),
        canvasId: z.string().min(1).max(80).optional(),
        content: z.string().trim().min(1).max(20000),
        hidden: z.boolean().optional(),
        modelId: z.string().min(1).max(300).optional(),
        reasoningEffort: z
          .enum(["none", "minimal", "low", "medium", "high", "xhigh"])
          .optional(),
        workspacePath: z.string().min(1).max(4096).optional(),
        workspaceGuard: z.enum(["ask", "allow"]).optional(),
        contextInput: z.string().trim().min(1).max(200000).optional(),
        sourceMaterial: z
          .object({
            id: z.string().uuid(),
            revision: z.string().regex(/^[a-f0-9]{64}$/),
          })
          .strict()
          .optional(),
        references: z
          .array(
            z
              .object({
                providerId: z.string().min(1).max(200),
                resourceId: z.string().min(1).max(200),
                title: z.string().min(1).max(200),
                revision: z.string().min(1).max(200).optional(),
              })
              .strict(),
          )
          .max(8),
      })
      .strict()
      .parse(value);
    return service.requestConversation(event.sender, {
      workspaceKey: input.workspaceKey,
      ...(input.canvasId ? { canvasId: input.canvasId } : {}),
      content: input.content,
      ...(input.hidden !== undefined ? { hidden: input.hidden } : {}),
      ...(input.modelId ? { modelId: input.modelId } : {}),
      ...(input.reasoningEffort
        ? { reasoningEffort: input.reasoningEffort }
        : {}),
      ...(input.workspacePath ? { workspacePath: input.workspacePath } : {}),
      ...(input.workspaceGuard ? { workspaceGuard: input.workspaceGuard } : {}),
      ...(input.contextInput ? { contextInput: input.contextInput } : {}),
      ...(input.sourceMaterial ? { sourceMaterial: input.sourceMaterial } : {}),
      references: input.references.map((reference) => ({
        providerId: reference.providerId,
        resourceId: reference.resourceId,
        title: reference.title,
        ...(reference.revision ? { revision: reference.revision } : {}),
      })),
    });
  });
  ipcMain.handle("surfaces:claim-conversation-request", (event, id: unknown) =>
    service.claimConversationRequest(
      parent(event),
      z.string().uuid().parse(id),
    ),
  );
  ipcMain.handle(
    "surfaces:complete-conversation-request",
    (event, id: unknown, error: unknown, started: unknown) =>
      service.completeConversationRequest(
        parent(event),
        z.string().uuid().parse(id),
        z.string().min(1).max(2000).optional().parse(error),
        z
          .object({ sessionId: z.string().uuid(), runId: z.string().uuid() })
          .strict()
          .optional()
          .parse(started),
      ),
  );
  const materialFiles = z
    .array(
      z
        .object({
          name: z.string().min(1).max(255),
          bytes: z
            .instanceof(Uint8Array)
            .refine((bytes) => bytes.byteLength <= MAX_ATTACHMENT_BYTES),
        })
        .strict(),
    )
    .min(1)
    .max(8);
  ipcMain.handle("surfaces:import-materials", (event, value: unknown) => {
    const input = z
      .object({
        id: z.string().min(1).max(200),
        projectId: z.string().min(1).max(200),
        locale: z.string().min(1).max(40),
        files: materialFiles,
      })
      .strict()
      .parse(value);
    return service.importMaterials(parent(event), input);
  });
  ipcMain.handle("frontend:materials-upload", (event, value: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    const files = materialFiles.parse(value);
    return service.uploadMaterials(event.sender, files);
  });
  ipcMain.handle("frontend:materials-resolve", (event, value: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    return service.resolveMaterials(
      event.sender,
      z.array(z.string().uuid()).max(8).parse(value),
    );
  });
  ipcMain.handle("frontend:materials-extract", (event, value: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    return service.extractMaterial(
      event.sender,
      z.string().uuid().parse(value),
    );
  });
  ipcMain.handle(
    "frontend:extract-conversation-attachment",
    (event, value: unknown) => {
      if (event.senderFrame !== event.sender.mainFrame)
        throw new Error("Top frame required");
      const input = z
        .object({
          sessionId: z.string().uuid(),
          messageId: z.string().min(1).max(200),
          attachmentId: z.string().uuid(),
        })
        .strict()
        .parse(value);
      return service.extractConversationAttachment(
        event.sender,
        input.sessionId,
        input.messageId,
        input.attachmentId,
      );
    },
  );
  ipcMain.handle(
    "surfaces:update-conversation",
    (event, id: unknown, state: unknown) => {
      const parsed = conversationViewStateSchema.parse(state);
      service.updateConversation(parent(event), z.string().uuid().parse(id), {
        sessionId: parsed.sessionId,
        omittedMessages: parsed.omittedMessages,
        messages: parsed.messages.map((message) => ({
          id: message.id,
          role: message.role,
          text: message.text,
          ...(message.model ? { model: message.model } : {}),
          ...(message.outcome ? { outcome: message.outcome } : {}),
          ...(message.truncated !== undefined
            ? { truncated: message.truncated }
            : {}),
        })),
        ...(parsed.actor ? { actor: parsed.actor } : {}),
        ...(parsed.run
          ? {
              run: {
                status: parsed.run.status,
                ...(parsed.run.model ? { model: parsed.run.model } : {}),
                ...(parsed.run.startMessageId
                  ? { startMessageId: parsed.run.startMessageId }
                  : {}),
              },
            }
          : {}),
        ...(parsed.live ? { live: parsed.live } : {}),
      });
    },
  );
  ipcMain.handle(
    "frontend:focus-conversation-message",
    (event, messageId: unknown, sessionId: unknown, mode: unknown) => {
      if (event.senderFrame !== event.sender.mainFrame)
        throw new Error("Top frame required");
      return service.focusConversationMessage(
        event.sender,
        z.string().min(1).max(200).parse(messageId),
        z.string().uuid().optional().parse(sessionId),
        z.enum(["open", "select"]).default("open").parse(mode),
      );
    },
  );
  ipcMain.handle("frontend:notification", (event, operation, input) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw Error("Top frame required");
    const op = z.enum(["publish", "update"]).parse(operation);
    return service.notification(
      event.sender,
      op,
      op === "update"
        ? z
            .object({ id: z.string().uuid(), patch: z.record(z.unknown()) })
            .strict()
            .parse(input)
        : input,
    );
  });
  ipcMain.handle("frontend:copy-text", (event, input: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw Error("Top frame required");
    service.copyText(
      event.sender,
      z
        .string()
        .max(2 * 1024 * 1024)
        .parse(input),
    );
  });
  const parent = (event: Electron.IpcMainInvokeEvent) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || event.senderFrame !== event.sender.mainFrame)
      throw new Error("Host renderer required");
    return window;
  };
  ipcMain.handle(
    "surfaces:composer-workbench-call",
    (event, id: unknown, call: unknown) =>
      service.composerWorkbenchCall(
        parent(event),
        z.string().uuid().parse(id),
        composerWorkbenchCallSchema.parse(
          call,
        ) as import("@modera/contracts").ComposerWorkbenchCall,
      ),
  );
  ipcMain.handle(
    "surfaces:commit-composer-draft",
    (event, binding: unknown, started: unknown) => {
      const value = composerDraftBindingSchema.parse(binding);
      return service.commitComposerDraft(
        parent(event),
        value as import("@modera/contracts").NativeComposerDraftBinding,
        z
          .object({ sessionId: z.string().uuid(), runId: z.string().uuid() })
          .strict()
          .parse(started),
      );
    },
  );
  ipcMain.handle("surfaces:composer-draft-receipt", (event, binding: unknown) =>
    service.composerDraftReceipt(
      parent(event),
      composerDraftBindingSchema.parse(binding),
    ),
  );
  ipcMain.handle("surfaces:mount", (event, input: unknown) =>
    service.mount(
      parent(event),
      z.union([surfaceRequestSchema, settingsRequestSchema]).parse(input) as
        | import("@modera/contracts").PluginUiRequest
        | import("@modera/contracts").PluginSettingsRequest,
    ),
  );
  ipcMain.handle("surfaces:layout", (event, id: unknown, bounds: unknown) =>
    service.layout(
      parent(event),
      z.string().uuid().parse(id),
      boundsSchema.parse(bounds),
    ),
  );
  ipcMain.handle(
    "surfaces:update-stage",
    (event, id: unknown, state: unknown) =>
      service.updateStage(
        parent(event),
        z.string().uuid().parse(id),
        stageStateSchema.parse(state),
      ),
  );
  ipcMain.handle("surfaces:close", (event, id: unknown) =>
    service.close(parent(event), z.string().uuid().parse(id)),
  );
  ipcMain.on("surfaces:resize-guide", (event, bounds: unknown) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || event.senderFrame !== event.sender.mainFrame) return;
    const parsed = bounds === null ? null : resizeGuideSchema.safeParse(bounds);
    if (parsed && !parsed.success) return;
    service.resizeGuide.show(window, parsed ? parsed.data : null);
  });
  ipcMain.handle("frontend:open-settings", (event, page) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    service.openSettings(
      event.sender,
      z
        .string()
        .regex(/^[a-z-]{0,40}$/)
        .optional()
        .parse(page),
    );
  });
  ipcMain.handle("frontend:open-conversation", (event, input: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    return service.openConversation(
      event.sender,
      z.string().uuid().parse(input),
    );
  });
  ipcMain.handle("frontend:ready", (event) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    service.ready(event.sender);
  });
  ipcMain.handle("frontend:snapshot", (event) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    return service.invoke(event.sender);
  });
  ipcMain.handle(
    "frontend:settings",
    (event, operation: unknown, input: unknown) => {
      if (event.senderFrame !== event.sender.mainFrame)
        throw new Error("Top frame required");
      const op = z
        .enum(["read", "save", "action", "pickFile"])
        .parse(operation);
      const value =
        op === "save"
          ? z
              .object({
                scope: z.enum(["global", "project"]).optional(),
                revision: z.number().int().nonnegative(),
                overrides: z
                  .record(
                    z.union([
                      z.string().max(4000),
                      z.boolean(),
                      z.number().finite(),
                    ]),
                  )
                  .refine((v) => Object.keys(v).length <= 40),
              })
              .strict()
              .parse(input)
          : op === "action"
            ? actionSchema.parse(input)
            : op === "read"
              ? z
                  .object({ scope: z.enum(["global", "project"]).optional() })
                  .strict()
                  .parse(input ?? {})
              : undefined;
      return service.settings(
        event.sender,
        op,
        value && "id" in value
          ? {
              id: value.id,
              ...(value.value === undefined ? {} : { value: value.value }),
            }
          : value,
      );
    },
  );
  ipcMain.handle("frontend:action", (event, input: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    const action = actionSchema.parse(input);
    return service.invoke(event.sender, {
      id: action.id,
      ...(action.value === undefined ? {} : { value: action.value }),
    });
  });
  ipcMain.on("frontend:pong", (event) => {
    if (event.senderFrame === event.sender.mainFrame)
      service.pong(event.sender);
  });
  ipcMain.handle(
    "frontend:open-panel",
    (event, input: unknown, resource: unknown) => {
      if (event.senderFrame !== event.sender.mainFrame)
        throw new Error("Top frame required");
      return service.openPanel(
        event.sender,
        z.string().min(1).max(200).parse(input),
        z.string().min(1).max(4000).optional().parse(resource),
      );
    },
  );
  ipcMain.handle("frontend:open-file", (event, input: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    return service.openFile(
      event.sender,
      z.string().min(1).max(2000).parse(input),
    );
  });
}
