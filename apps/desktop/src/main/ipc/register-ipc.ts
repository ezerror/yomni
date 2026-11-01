import { open } from "node:fs/promises";
import { resourceReferencePath } from "../infrastructure/resource-artifacts";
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
import type { AppShellCall } from "../plugins/embedded/app-shell";
import type { ProjectAccess as ProjectService } from "../projects/project-client";
import type { RunId, SessionId, StartRunInput } from "@anypal/contracts";
import type { ConversationService } from "../services/conversation-service";
import type { ModelProfileService } from "../services/model-profile-service";
import type { RunService } from "../services/run-service";
import { idSchema, startRunSchema } from "./schemas";
import { hostIpcResult } from "./host-ipc-result";
import { HostError } from "../infrastructure/host-error";
import { registerTaskbarBadge } from "../window/taskbar-badge";
import { recordRunStartTiming } from "../services/run-start-timing";
import { LinkPreviewService } from "../services/link-preview-service";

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
      height: 36,
    });
  });
}

export function registerIpc(
  conversations: ConversationService,
  models: ModelProfileService,
  runs: RunService,
  projects: ProjectService,
  attachments: AttachmentService,
  call: AppShellCall,
  composerStartGuard?: import("../plugin-surfaces/composer-start-journal").ComposerDraftStartGuard,
): void {
  registerTaskbarBadge();
  const linkPreviews = new LinkPreviewService();
  ipcMain.handle("app:link-preview", (event, input: unknown) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Host window required");
    return linkPreviews.get(z.string().min(1).max(4000).parse(input));
  });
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
    return parsed.data === "independent"
      ? parsed.data
      : projects.get(parsed.data).id;
  };
  // IPC authenticates the window; validation and domain rules live in the provider.
  const conversationCall = (
    channel: string,
    alias: string,
    method: string,
    wrap = true,
  ) => {
    ipcMain.handle(channel, (event, input: unknown) => {
      const invoke = () => {
        if (
          !BrowserWindow.fromWebContents(event.sender) ||
          event.senderFrame !== event.sender.mainFrame
        )
          throw new Error("Host window required");
        return call(alias, method, input);
      };
      return wrap ? hostIpcResult(invoke) : invoke();
    });
  };
  conversationCall(
    "conversations:set-bookmark",
    "conversationOperations",
    "setBookmark",
    false,
  );
  conversationCall(
    "conversations:preview-message-deletion",
    "conversations",
    "previewMessageDeletion",
  );
  conversationCall(
    "conversations:delete-message-turn",
    "conversationOperations",
    "deleteMessageTurn",
  );
  conversationCall(
    "conversations:fork",
    "conversationOperations",
    "fork",
    false,
  );
  conversationCall(
    "conversations:clear-queue",
    "conversationOperations",
    "clearQueue",
  );
  conversationCall(
    "conversations:change-queued-input",
    "conversationOperations",
    "changeQueuedInput",
  );
  conversationCall("conversations:search", "conversations", "search");
  ipcMain.handle("executors:list", (event, input: unknown) =>
    hostIpcResult(() => {
      if (
        !BrowserWindow.fromWebContents(event.sender) ||
        event.senderFrame !== event.sender.mainFrame
      )
        throw new Error("Host window required");
      const id = projectId(
        z.object({ projectId: z.string() }).strict().parse(input).projectId,
      );
      return call("executors", "list", { projectId: id }, id);
    }),
  );
  ipcMain.handle("conversations:list", (_event, projectId: unknown) =>
    hostIpcResult(() => call("conversations", "list", { projectId })),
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
    const target = await resourceReferencePath(value.path, {
      projectId: value.projectId,
      sessionId: value.sessionId,
      ...(workspace.path ? { workspacePath: workspace.path } : {}),
    });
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
  conversationCall("conversations:workspace", "conversations", "workspace");
  conversationCall("conversations:update", "conversationOperations", "update");
  ipcMain.handle("conversations:delete", (_event, input: unknown) =>
    hostIpcResult(() =>
      call(
        "conversationOperations",
        "remove",
        typeof input === "string" ? { id: input } : input,
      ),
    ),
  );
  ipcMain.handle(
    "conversations:create",
    (_event, projectId: unknown, options: unknown) =>
      hostIpcResult(() => {
        const parsed = z
          .object({ hidden: z.boolean().optional() })
          .strict()
          .optional()
          .parse(options);
        return call("conversationOperations", "create", {
          projectId: projectId === null ? "independent" : projectId,
          ...parsed,
        });
      }),
  );
  ipcMain.handle("conversations:get", (_event, id: unknown) =>
    hostIpcResult(() => call("conversations", "get", { id })),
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
  handleRun("runs:continue-without-workspace", (_event, runId: unknown) =>
    runs.continueWithoutWorkspacePreparation(idSchema.parse(runId) as RunId),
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
