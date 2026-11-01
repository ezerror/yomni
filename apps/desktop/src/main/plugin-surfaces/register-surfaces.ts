import {
  slotRequestSchema,
  frontendServiceCallSchema,
  frontendServiceOpenSchema,
  frontendServiceChannelSchema,
} from "@anypal/plugin-host";
import {
  FRONTEND_COMMAND_DEFINITIONS,
  isFrontendCommand,
} from "@anypal/contracts";
import { AsyncLocalStorage } from "node:async_hooks";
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
  const commandHandlers = new Map<
    string,
    Parameters<typeof ipcMain.handle>[1]
  >();
  const sources = new AsyncLocalStorage<{
    id: string;
    owner: string;
    event: Electron.IpcMainInvokeEvent;
  }>();
  service.registerHostCommands(
    "pal.host.frontend",
    FRONTEND_COMMAND_DEFINITIONS.map((definition) => ({
      ...definition,
      run: (input, execution) => {
        const source = sources.getStore();
        if (
          !source ||
          source.id !== definition.id ||
          source.owner !== execution.callers?.at(-1)
        )
          throw new Error("Guest command source unavailable");
        const handler = commandHandlers.get(definition.id);
        if (!handler) throw new Error("Guest command unavailable");
        return handler(source.event, ...(input as { args: unknown[] }).args);
      },
    })),
  );
  const handle: typeof ipcMain.handle = (channel, listener) => {
    if (isFrontendCommand(channel)) {
      commandHandlers.set(channel, listener);
      return;
    }
    ipcMain.handle(channel, (event, ...args) => {
      if (
        (channel.startsWith("pal.frontend.") ||
          channel.startsWith("pal.command.") ||
          channel.startsWith("pal.service.")) &&
        channel !== "pal.frontend.ready"
      )
        service.assertGuestActive(event.sender);
      return listener(event, ...args);
    });
  };
  registerPanelMenu();
  handle("surfaces:page-scope-reply", (event, raw: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    const value = z
      .object({ requestId: z.string().uuid(), sessionId: z.string().max(200) })
      .strict()
      .parse(raw);
    service.resolvePageScope(event.sender, value.requestId, value.sessionId);
  });
  handle("pal.frontend.slots", (event, raw: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    if (JSON.stringify(raw).length > 2_100_000)
      throw new Error("Slot request too large");
    const input = z
      .object({
        request: slotRequestSchema,
        epoch: z.number().int().nonnegative(),
      })
      .strict()
      .parse(raw);
    return service.slotCall(event.sender, input.request, input.epoch);
  });
  handle("pal.frontend.providers", (event, raw: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    const value = z
      .object({
        operation: z.enum(["available", "execute"]),
        id: z.string().min(1).max(120),
        version: z.number().int().positive(),
        input: z.unknown().optional(),
        epoch: z.number().int().nonnegative(),
      })
      .strict()
      .parse(raw);
    return service.providerCall(event.sender, value, value.epoch);
  });
  handle("pal.service.call", (event, raw: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    const value = frontendServiceCallSchema
      .extend({ epoch: z.number().int().nonnegative() })
      .parse(raw);
    return service.serviceCall(event.sender, value, value.epoch);
  });
  handle("pal.service.open", (event, raw: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    const value = frontendServiceOpenSchema
      .extend({ epoch: z.number().int().nonnegative() })
      .parse(raw);
    return service.serviceOpen(event.sender, value, value.epoch);
  });
  for (const operation of ["next", "close"] as const)
    handle(`pal.service.${operation}`, (event, raw: unknown) => {
      if (event.senderFrame !== event.sender.mainFrame)
        throw new Error("Top frame required");
      const value = frontendServiceChannelSchema
        .extend({ epoch: z.number().int().nonnegative() })
        .parse(raw);
      return operation === "next"
        ? service.serviceNext(event.sender, value.id, value.epoch)
        : service.serviceClose(event.sender, value.id, value.epoch);
    });
  handle("pal.command.isAvailable", (event, raw: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    const value = z
      .object({
        id: z.string().min(1).max(120),
        epoch: z.number().int().nonnegative(),
      })
      .strict()
      .parse(raw);
    return service.commandAvailable(event.sender, value.id, value.epoch);
  });
  handle("pal.command.execute", (event, raw: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    const input = z
      .object({
        id: z.string().min(1).max(120),
        input: z.unknown(),
        epoch: z.number().int().nonnegative(),
      })
      .strict()
      .parse(raw);
    if (isFrontendCommand(input.id))
      return sources.run(
        { id: input.id, owner: service.commandOwner(event.sender), event },
        () =>
          service.executeRegisteredHostCommand(
            event.sender,
            input.id,
            input.input,
            input.epoch,
          ),
      );
    return service.executeCommand(
      event.sender,
      input.id,
      input.input,
      input.epoch,
    );
  });
  handle("pal.frontend.context", (event, epoch: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    return service.currentContext(
      event.sender,
      z.number().int().nonnegative().parse(epoch),
    );
  });
  handle("pal.frontend.set-theme", (event, value: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    service.setTheme(
      event.sender,
      z.enum(["system", "light", "dark"]).parse(value),
    );
  });
  handle("pal.frontend.list-models", (event) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    return service.listModels(event.sender);
  });
  handle("pal.frontend.pick-workspace-directory", (event) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    return service.pickWorkspaceDirectory(event.sender);
  });
  handle("pal.frontend.focus-composer-draft", (event, value: unknown) => {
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
  handle(
    "surfaces:rebind-conversation",
    (event, id: unknown, sessionId: unknown) =>
      service.rebindConversation(
        parent(event),
        z.string().uuid().parse(id),
        z.union([z.literal(""), z.string().uuid()]).parse(sessionId),
      ),
  );
  handle("pal.frontend.request-conversation", (event, value: unknown) => {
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
          .enum([
            "none",
            "minimal",
            "low",
            "medium",
            "high",
            "xhigh",
            "max",
            "default",
          ])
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
  handle("surfaces:claim-conversation-request", (event, id: unknown) =>
    service.claimConversationRequest(
      parent(event),
      z.string().uuid().parse(id),
    ),
  );
  handle(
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
  handle("surfaces:import-materials", (event, value: unknown) => {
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
  handle("pal.frontend.materials-upload", (event, value: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    const files = materialFiles.parse(value);
    return service.uploadMaterials(event.sender, files);
  });
  handle("pal.frontend.materials-resolve", (event, value: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    return service.resolveMaterials(
      event.sender,
      z.array(z.string().uuid()).max(8).parse(value),
    );
  });
  handle("pal.frontend.materials-extract", (event, value: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    return service.extractMaterial(
      event.sender,
      z.string().uuid().parse(value),
    );
  });
  handle(
    "pal.frontend.extract-conversation-attachment",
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
  handle(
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
  handle(
    "pal.frontend.focus-conversation-message",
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
  handle("pal.frontend.copy-text", (event, input: unknown) => {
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
  handle(
    "surfaces:composer-workbench-call",
    (event, id: unknown, call: unknown) =>
      service.composerWorkbenchCall(
        parent(event),
        z.string().uuid().parse(id),
        composerWorkbenchCallSchema.parse(
          call,
        ) as import("@anypal/contracts").ComposerWorkbenchCall,
      ),
  );
  handle(
    "surfaces:commit-composer-draft",
    (event, binding: unknown, started: unknown) => {
      const value = composerDraftBindingSchema.parse(binding);
      return service.commitComposerDraft(
        parent(event),
        value as import("@anypal/contracts").NativeComposerDraftBinding,
        z
          .object({ sessionId: z.string().uuid(), runId: z.string().uuid() })
          .strict()
          .parse(started),
      );
    },
  );
  handle("surfaces:composer-draft-receipt", (event, binding: unknown) =>
    service.composerDraftReceipt(
      parent(event),
      composerDraftBindingSchema.parse(binding),
    ),
  );
  handle("surfaces:mount", (event, input: unknown) =>
    service.mount(
      parent(event),
      z.union([surfaceRequestSchema, settingsRequestSchema]).parse(input) as
        | import("@anypal/contracts").PluginUiRequest
        | import("@anypal/contracts").PluginSettingsRequest,
    ),
  );
  handle("surfaces:layout", (event, id: unknown, bounds: unknown) =>
    service.layout(
      parent(event),
      z.string().uuid().parse(id),
      boundsSchema.parse(bounds),
    ),
  );
  handle("surfaces:switch-panel", (event, id: unknown, input: unknown) =>
    service.switchPanel(
      parent(event),
      z.string().uuid().parse(id),
      surfaceRequestSchema.parse(
        input,
      ) as import("@anypal/contracts").PluginUiRequest,
    ),
  );
  handle("surfaces:suspend-panel", (event, id: unknown) =>
    service.suspendPanel(parent(event), z.string().uuid().parse(id), true),
  );
  handle("surfaces:update-stage", (event, id: unknown, state: unknown) =>
    service.updateStage(
      parent(event),
      z.string().uuid().parse(id),
      stageStateSchema.parse(state),
    ),
  );
  handle("surfaces:close", (event, id: unknown) =>
    service.close(parent(event), z.string().uuid().parse(id)),
  );
  ipcMain.on("surfaces:resize-guide", (event, bounds: unknown) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || event.senderFrame !== event.sender.mainFrame) return;
    const parsed = bounds === null ? null : resizeGuideSchema.safeParse(bounds);
    if (parsed && !parsed.success) return;
    service.resizeGuide.show(window, parsed ? parsed.data : null);
  });
  handle("pal.frontend.open-settings", (event, page) => {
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
  handle("pal.frontend.open-conversation", (event, input: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    return service.openConversation(
      event.sender,
      z.string().uuid().parse(input),
    );
  });
  handle("pal.frontend.ready", (event) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    service.ready(event.sender);
  });
  handle("pal.frontend.snapshot", (event, epoch: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    return service.invoke(
      event.sender,
      undefined,
      z.number().int().nonnegative().parse(epoch),
    );
  });
  handle(
    "pal.frontend.settings",
    (event, operation: unknown, input: unknown) => {
      if (event.senderFrame !== event.sender.mainFrame)
        throw new Error("Top frame required");
      const op = z.enum(["read", "save", "pickFile"]).parse(operation);
      const value =
        op === "save"
          ? z
              .object({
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
          : op === "read"
            ? z
                .object({})
                .strict()
                .parse(input ?? {})
            : undefined;
      return service.settings(event.sender, op, value);
    },
  );
  handle("pal.frontend.action", (event, input: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    const action = actionSchema
      .extend({ epoch: z.number().int().nonnegative() })
      .parse(input);
    return service.invoke(
      event.sender,
      {
        id: action.id,
        ...(action.value === undefined ? {} : { value: action.value }),
      },
      action.epoch,
    );
  });
  ipcMain.on("pal.frontend.pong", (event) => {
    if (event.senderFrame === event.sender.mainFrame)
      service.pong(event.sender);
  });
  handle(
    "pal.frontend.open-panel",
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
  handle("pal.frontend.open-file", (event, input: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Top frame required");
    return service.openFile(
      event.sender,
      z.string().min(1).max(2000).parse(input),
    );
  });
}
