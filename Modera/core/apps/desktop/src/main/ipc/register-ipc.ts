import { registerModelIpc } from "./register-model-ipc";
import { app, BrowserWindow, ipcMain, nativeTheme } from "electron";
import { z } from "zod";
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
import {
  conversationUpdateSchema,
  idSchema,
  startRunSchema,
} from "./schemas";

export function registerIpc(
  conversations: ConversationService,
  models: ModelProfileService,
  runs: RunService,
  projects: ProjectService,
): void {
  ipcMain.handle("app:get-version", () => app.getVersion());
  ipcMain.handle("app:set-theme", (event, input: unknown) => {
    const theme = z.enum(["system", "light", "dark"]).parse(input);
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) return;
    // Chromium propagates this preference to isolated plugin renderers as well.
    nativeTheme.themeSource = theme;
    const dark = nativeTheme.shouldUseDarkColors;
    window.setBackgroundColor(dark ? "#15171c" : "#edf1f6");
    window.setTitleBarOverlay({
      color: "#00000000",
      symbolColor: dark ? "#b5bbc8" : "#536178",
      height: 38,
    });
  });
  const projectId = (input: unknown): string =>
    projects.get(z.string().min(1).max(80).parse(input)).id;
  ipcMain.handle("conversations:list", (_event, input: unknown) =>
    conversations.list(projectId(input)),
  );
  ipcMain.handle("conversations:update", (_event, input: unknown) => {
    const { id, patch } = conversationUpdateSchema.parse(input);
    return conversations.update(id as SessionId, patch as ConversationPatch);
  });
  ipcMain.handle("conversations:delete", async (_event, input: unknown) => {
    const request = z.union([idSchema.transform(id => ({ id, forgetDerivedData: false })), z.object({ id: idSchema, forgetDerivedData: z.boolean() }).strict()]).parse(input);
    await runs.deleteSession(request.id as SessionId, request.forgetDerivedData);
  });
  ipcMain.handle("conversations:create", (_event, input: unknown) =>
    conversations.create(projectId(input)),
  );
  ipcMain.handle("conversations:get", (_event, id: SessionId) =>
    conversations.get(idSchema.parse(id) as SessionId),
  );
  registerModelIpc(models);
  ipcMain.handle("runs:start", (_event, raw: unknown) => {
    const input = startRunSchema.parse(raw);
    return runs.start({ ...input, sessionId: input.sessionId as SessionId });
  });
  ipcMain.handle("runs:list", () => runs.list());
  ipcMain.handle("runs:cancel", (_event, runId: RunId) =>
    runs.cancel(idSchema.parse(runId) as RunId),
  );
  ipcMain.handle("runs:pause", (_event, runId: RunId) =>
    runs.pause(idSchema.parse(runId) as RunId),
  );
  ipcMain.handle("runs:resume", (_event, runId: RunId) =>
    runs.resume(idSchema.parse(runId) as RunId),
  );
  ipcMain.handle("runs:enqueue", (_event, raw: unknown) => {
    const input = z
      .object({
        runId: idSchema,
        sessionId: idSchema,
        projectId: z.string().min(1),
        content: z.string().trim().max(100_000),
        attachmentIds: z.array(idSchema).max(8).default([]),
      })
      .strict()
      .parse(raw);
    return runs.enqueue({
      ...input,
      runId: input.runId as RunId,
      sessionId: input.sessionId as SessionId,
    });
  });
}
