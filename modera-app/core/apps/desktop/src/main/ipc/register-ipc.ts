import { open } from "node:fs/promises";
import { isAbsolute, relative } from "node:path";
import {
  imagePath,
  imageReferencePath,
} from "../infrastructure/image-artifacts";
import { readExactFile } from "../infrastructure/read-exact-file";
import { registerModelIpc } from "./register-model-ipc";
import type { AttachmentService } from "../extensions/attachment-service";
import {
  app,
  BrowserWindow,
  ipcMain,
  nativeTheme,
  nativeImage,
  type IpcMainInvokeEvent,
} from "electron";
import { z } from "zod";
import { conversationWorkspace } from "../services/conversation-workspace";
import { searchConversations } from "../services/conversation-search";
import type { HistoryIndexClient } from "../infrastructure/history-index-client";
import type { ProjectService } from "../projects/project-service";
import type {
  ConversationPatch,
  RunId,
  SessionId,
  StartRunInput,
} from "@modera/contracts";
import type { ConversationService } from "../services/conversation-service";
import type { ModelProfileService } from "../services/model-profile-service";
import type { RunService } from "../services/run-service";
import { conversationUpdateSchema, idSchema, startRunSchema } from "./schemas";
import { hostIpcResult } from "./host-ipc-result";
import { HostError } from "../infrastructure/host-error";
import { registerTaskbarBadge } from "../window/taskbar-badge";
import { recordRunStartTiming } from "../services/run-start-timing";

export function registerThemeIpc(): void {
  ipcMain.handle("app:set-theme", (event, input: unknown) => {
    const theme = z.enum(["system", "light", "dark"]).parse(input);
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) return;
    // Chromium propagates this preference to isolated plugin renderers as well.
    nativeTheme.themeSource = theme;
    const dark = nativeTheme.shouldUseDarkColors;
    if (event.sender.getURL().endsWith("#account")) {
      window.setBackgroundColor("#00000000");
      return;
    }
    window.setBackgroundColor(dark ? "#15171c" : "#edf1f6");
    window.setTitleBarOverlay({
      color: "#00000000",
      symbolColor: dark ? "#b5bbc8" : "#536178",
      height: 44,
    });
  });
}

export function registerIpc(
  conversations: ConversationService,
  models: ModelProfileService,
  runs: RunService,
  projects: ProjectService,
  attachments: AttachmentService,
  historyIndex: HistoryIndexClient,
  composerStartGuard?: import("../plugin-surfaces/composer-start-journal").ComposerDraftStartGuard,
): void {
  registerTaskbarBadge();
  ipcMain.handle("app:set-zoom", (event, raw: unknown) => {
    const factor = z.number().min(0.8).max(1.5).parse(raw);
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host window required");
    event.sender.setZoomFactor(factor);
  });
  ipcMain.handle("app:get-version", () => app.getVersion());
  const projectId = (input: unknown): string => {
    const parsed = z.string().min(1).max(80).safeParse(input);
    if (!parsed.success)
      throw new HostError(
        "INVALID_STATE",
        "project-catalog",
        "无效的项目标识",
        false,
      );
    return projects.get(parsed.data).id;
  };
  ipcMain.handle("conversations:set-bookmark", (event, raw: unknown) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host window required");
    const input = z
      .object({
        id: idSchema,
        projectId: z.string().min(1).max(80),
        messageId: z.string().min(1).max(200),
        bookmarked: z.boolean(),
      })
      .strict()
      .parse(raw);
    return conversations.setBookmark(
      input.id as SessionId,
      projectId(input.projectId),
      input.messageId,
      input.bookmarked,
    );
  });
  const messageDeletionSchema = z
    .object({
      id: idSchema,
      projectId: z.string().min(1).max(80),
      messageId: z.string().min(1).max(200),
    })
    .strict();
  ipcMain.handle(
    "conversations:preview-message-deletion",
    (event, raw: unknown) => {
      if (
        !BrowserWindow.fromWebContents(event.sender) ||
        event.senderFrame !== event.sender.mainFrame
      )
        throw new Error("Host window required");
      const input = messageDeletionSchema.parse(raw);
      return hostIpcResult(() =>
        conversations.previewMessageDeletion(
          input.id as SessionId,
          projectId(input.projectId),
          input.messageId,
        ),
      );
    },
  );
  ipcMain.handle("conversations:delete-message-turn", (event, raw: unknown) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host window required");
    const input = messageDeletionSchema
      .extend({ revision: z.string().regex(/^[a-f0-9]{64}$/) })
      .parse(raw);
    return hostIpcResult(() =>
      runs.deleteMessageTurn(
        input.id as SessionId,
        projectId(input.projectId),
        input.messageId,
        input.revision,
      ),
    );
  });
  ipcMain.handle("conversations:fork", (event, raw: unknown) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host window required");
    const input = z
      .object({
        id: idSchema,
        projectId: z.string().min(1).max(80),
        messageId: z.string().min(1).max(200),
        editContent: z.string().max(100000).optional(),
      })
      .strict()
      .parse(raw);
    return conversations.fork(
      input.id as SessionId,
      projectId(input.projectId),
      input.messageId,
      (id) => attachments.clone(id),
      (ids) => attachments.remove(ids),
      input.editContent,
    );
  });
  ipcMain.handle("conversations:clear-queue", (event, raw: unknown) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host window required");
    const input = z
      .object({
        id: idSchema,
        projectId: z.string().min(1).max(80),
        expectedIds: z.array(idSchema).min(1).max(16),
        expectedContents: z
          .array(z.string().max(100000))
          .min(1)
          .max(16)
          .optional(),
      })
      .strict()
      .parse(raw);
    return hostIpcResult(() =>
      conversations.clearQueuedInputs(
        input.id as SessionId,
        projectId(input.projectId),
        input.expectedIds,
        input.expectedContents,
      ),
    );
  });
  ipcMain.handle(
    "conversations:change-queued-input",
    (event, input: unknown) => {
      if (
        !BrowserWindow.fromWebContents(event.sender) ||
        event.senderFrame !== event.sender.mainFrame
      )
        throw new Error("Host window required");
      const value = z
        .object({
          id: idSchema,
          projectId: z.string().min(1).max(80),
          messageId: idSchema,
          change: z.union([
            z.object({ content: z.string().max(100000) }).strict(),
            z.object({ remove: z.literal(true) }).strict(),
            z.object({ move: z.enum(["up", "down"]) }).strict(),
          ]),
        })
        .strict()
        .parse(input);
      return hostIpcResult(() =>
        conversations.changeQueuedInput(
          value.id as SessionId,
          projectId(value.projectId),
          value.messageId,
          value.change,
        ),
      );
    },
  );
  ipcMain.handle("conversations:list", (_event, input: unknown) =>
    hostIpcResult(() => conversations.list(projectId(input))),
  );
  ipcMain.handle("conversations:search", (event, input: unknown) =>
    hostIpcResult(async () => {
      if (
        !BrowserWindow.fromWebContents(event.sender) ||
        event.senderFrame !== event.sender.mainFrame
      )
        throw new HostError(
          "INVALID_STATE",
          "conversation-search",
          "Conversation search requires the host window",
          false,
        );
      const request = z
        .object({
          projectIds: z.array(z.string().min(1).max(80)).min(1).max(100),
          query: z.string().max(200),
        })
        .strict()
        .parse(input);
      const ids = [...new Set(request.projectIds.map(projectId))];
      return searchConversations(
        conversations,
        historyIndex,
        ids,
        request.query,
      );
    }),
  );
  ipcMain.handle("attachments:local-image", async (event, input: unknown) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host renderer required");
    const value = z
      .object({
        projectId: z.string().min(1).max(200),
        sessionId: z.string().uuid(),
        path: z.string().min(1).max(2000),
      })
      .strict()
      .parse(input);
    if (!/\.(png|jpe?g|webp|gif|bmp)$/i.test(value.path)) return null;
    const workspace = await conversationWorkspace(
      projects,
      conversations,
      projectId(value.projectId),
      value.sessionId,
    );
    if (!workspace.path) return null;
    let target: string;
    if (isAbsolute(value.path)) {
      try {
        target = await imagePath(
          workspace.path,
          relative(workspace.path, value.path),
        );
      } catch {
        target = await imageReferencePath(workspace.path, value.path);
      }
    } else
      target = await imagePath(workspace.path, value.path.replace(/^\.\//, ""));
    const handle = await open(target, "r");
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > 25 * 1024 * 1024) return null;
      const bytes = await readExactFile(
        handle,
        info.size,
        "Image changed while reading",
      );
      const image = nativeImage.createFromBuffer(bytes);
      if (image.isEmpty()) return null;
      const size = image.getSize();
      const scale = Math.min(1, 1800 / size.width, 1400 / size.height);
      return image
        .resize({
          width: Math.max(1, Math.round(size.width * scale)),
          height: Math.max(1, Math.round(size.height * scale)),
        })
        .toDataURL();
    } finally {
      await handle.close();
    }
  });
  ipcMain.handle("conversations:workspace", (event, input: unknown) =>
    hostIpcResult(async () => {
      if (
        !BrowserWindow.fromWebContents(event.sender) ||
        event.senderFrame !== event.sender.mainFrame
      )
        throw new HostError(
          "INVALID_STATE",
          "conversation-workspace",
          "Conversation workspace requires the host window",
          false,
        );
      const value = z
        .object({
          projectId: z.string().min(1).max(200),
          sessionId: z.string().uuid().optional(),
        })
        .strict()
        .parse(input);
      return conversationWorkspace(
        projects,
        conversations,
        projectId(value.projectId),
        value.sessionId,
      );
    }),
  );
  ipcMain.handle("conversations:update", (_event, input: unknown) => {
    return hostIpcResult(() => {
      const parsed = conversationUpdateSchema.safeParse(input);
      if (!parsed.success)
        throw new HostError(
          "INVALID_STATE",
          "session-update",
          "无效的对话更新内容",
          false,
        );
      const { id, patch } = parsed.data;
      return conversations.update(id as SessionId, patch as ConversationPatch);
    });
  });
  ipcMain.handle("conversations:delete", (_event, input: unknown) =>
    hostIpcResult(async () => {
      const request = z
        .union([
          idSchema.transform((id) => ({ id, forgetDerivedData: false })),
          z.object({ id: idSchema, forgetDerivedData: z.boolean() }).strict(),
        ])
        .safeParse(input);
      if (!request.success)
        throw new HostError(
          "INVALID_STATE",
          "session-delete",
          "无效的对话删除请求",
          false,
        );
      await runs.deleteSession(
        request.data.id as SessionId,
        request.data.forgetDerivedData,
      );
    }),
  );
  ipcMain.handle(
    "conversations:create",
    (_event, input: unknown, options: unknown) =>
      hostIpcResult(async () => {
        const parsed = z
          .object({ hidden: z.boolean().optional() })
          .strict()
          .optional()
          .parse(options);
        const conversation = await conversations.create(
          input === null ? "independent" : projectId(input),
          parsed?.hidden === true ? { hidden: true } : undefined,
        );
        await projects.ensureWorkspace(conversation.projectId, conversation.id);
        return conversation;
      }),
  );
  ipcMain.handle("conversations:get", (_event, input: unknown) =>
    hostIpcResult(() => {
      const id = idSchema.safeParse(input);
      if (!id.success)
        throw new HostError(
          "INVALID_STATE",
          "session-read",
          "无效的对话标识",
          false,
        );
      return conversations.get(id.data as SessionId);
    }),
  );
  registerModelIpc(models);
  const handleRun = (
    channel: string,
    handler: (event: IpcMainInvokeEvent, raw: unknown) => unknown,
  ) =>
    ipcMain.handle(channel, (event, raw: unknown) =>
      hostIpcResult(() => handler(event, raw)),
    );
  handleRun("runs:timing", (event, raw: unknown) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host window required");
    const entry = z
      .object({
        phase: z.enum([
          "renderer.send",
          "renderer.dispatch",
          "renderer.references",
          "renderer.composer.list",
          "renderer.composer.call",
          "renderer.session.create",
          "renderer.run.start",
          "renderer.run.event",
        ]),
        traceId: z.string().uuid(),
        sessionId: idSchema.optional(),
        elapsedMs: z.number().min(0).max(600000).optional(),
      })
      .strict()
      .parse(raw);
    recordRunStartTiming(entry);
  });
  handleRun("runs:interrupt-with-queued", (event, raw: unknown) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host window required");
    const input = startRunSchema
      .omit({ content: true, attachmentIds: true })
      .extend({ messageId: idSchema })
      .strict()
      .parse(raw);
    return runs.interruptWithQueued({
      ...input,
      projectId: projectId(input.projectId),
      sessionId: input.sessionId as SessionId,
    });
  });
  handleRun("runs:retry-queued", (event, raw: unknown) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host window required");
    const input = startRunSchema
      .omit({ content: true, attachmentIds: true })
      .strict()
      .parse(raw);
    return runs.retryQueued({
      ...input,
      projectId: projectId(input.projectId),
      sessionId: input.sessionId as SessionId,
    });
  });
  handleRun("runs:start", async (event, raw: unknown) => {
    const envelope = z
      .object({ input: z.unknown(), draftBinding: z.unknown().optional() })
      .strict()
      .safeParse(raw);
    if (envelope.success) {
      if (!composerStartGuard || envelope.data.draftBinding === undefined)
        throw new Error("Composer startup guard unavailable");
      const input = startRunSchema.parse(envelope.data.input);
      if (input.contextMode !== "compiled")
        throw new Error("Composer drafts require compiled native context");
      const receipt = await composerStartGuard(
        event,
        envelope.data.draftBinding,
        input.projectId,
        undefined,
        async () => ({
          ...(await runs.start({
            ...input,
            sessionId: input.sessionId as SessionId,
          })),
          sessionId: input.sessionId,
        }),
      );
      return { runId: receipt.runId as RunId };
    }
    const input = startRunSchema.parse(raw);
    return runs.start({ ...input, sessionId: input.sessionId as SessionId });
  });
  handleRun("runs:list", () => runs.list());
  handleRun("runs:cancel", (_event, runId: unknown) =>
    runs.cancel(idSchema.parse(runId) as RunId),
  );
  handleRun("runs:enqueue", (_event, raw: unknown) => {
    const input = z
      .object({
        runId: idSchema,
        sessionId: idSchema,
        projectId: z.string().min(1),
        content: z.string().trim().max(100_000),
        attachmentIds: z.array(idSchema).max(8).default([]),
        timing: z.enum(["after-turn", "steer"]).optional(),
      })
      .strict()
      .parse(raw);
    return runs.enqueue({
      projectId: input.projectId,
      content: input.content,
      attachmentIds: input.attachmentIds,
      ...(input.timing ? { timing: input.timing } : {}),
      runId: input.runId as RunId,
      sessionId: input.sessionId as SessionId,
    });
  });
  handleRun("runs:steer-queued", (event, raw: unknown) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host window required");
    const input = z
      .object({
        runId: idSchema,
        sessionId: idSchema,
        projectId: z.string().min(1),
        messageId: idSchema,
      })
      .strict()
      .parse(raw);
    return runs.steerQueued({
      ...input,
      runId: input.runId as RunId,
      sessionId: input.sessionId as SessionId,
    });
  });
}
