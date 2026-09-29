import { dialog, ipcMain, shell } from "electron";
import { z } from "zod";
import type { ProjectService } from "../projects/project-service";
import type { ConversationService } from "../services/conversation-service";
import type { PluginService } from "../plugins/plugin-service";
import { HostError } from "../infrastructure/host-error";
import { hostIpcResult } from "./host-ipc-result";

const idSchema = z.string().min(1).max(80);
export function registerProjectIpc(
  projects: ProjectService,
  conversations: ConversationService,
  plugins: PluginService,
  onRemoved: (id: string) => Promise<void> = async () => {},
): void {
  ipcMain.handle("projects:list", () => projects.snapshot());
  ipcMain.handle("projects:openers", (_event, input: unknown) => {
    const { projectId } = z
      .object({ projectId: idSchema })
      .strict()
      .parse(input);
    // Openers follow the project's own enablement, so the list is resolved per
    // project. An unknown project is rejected here rather than silently empty.
    return plugins.listOpeners(projects.get(projectId).id);
  });
  ipcMain.handle("projects:open-with", async (_event, input: unknown) => {
    const { id, opener } = z
      .object({ id: idSchema, opener: idSchema })
      .strict()
      .parse(input);
    const project = projects.get(id);
    // The directory always comes from the host's own project record. The renderer
    // only names an opener; it never supplies a path or a command.
    if (!(await plugins.openProjectWith(opener, project.path, project.id)))
      throw new Error("Editor unavailable");
  });
  ipcMain.handle("projects:reveal", async (_event, input: unknown) => {
    const error = await shell.openPath(
      projects.get(idSchema.parse(input)).path,
    );
    if (error) throw new Error(error);
  });
  ipcMain.handle("projects:import", async () => {
    const result = await dialog.showOpenDialog({
      properties: ["openDirectory"],
    });
    if (!result.canceled && result.filePaths[0])
      await projects.importDirectory(result.filePaths[0]);
  });
  ipcMain.handle("projects:create", async (_event, input: unknown) => {
    const name = z.string().trim().min(1).max(80).parse(input);
    const result = await dialog.showOpenDialog({
      properties: ["openDirectory"],
    });
    if (!result.canceled && result.filePaths[0])
      await projects.createDirectory(result.filePaths[0], name);
  });
  ipcMain.handle("projects:select", (_event, input: unknown) =>
    hostIpcResult(() => projects.select(idSchema.parse(input))),
  );
  ipcMain.handle("projects:rename", (_event, input: unknown) => {
    const { id, name } = z
      .object({ id: idSchema, name: z.string().trim().min(1).max(80) })
      .strict()
      .parse(input);
    return hostIpcResult(() => projects.rename(id, name));
  });
  ipcMain.handle("projects:remove", (_event, input: unknown) =>
    hostIpcResult(async () => {
      const id = idSchema.parse(input);
      projects.get(id);
      if ((await conversations.list(id)).length)
        throw new HostError(
          "INVALID_STATE",
          "project-lifecycle",
          "请先删除该项目的会话（包括归档会话），再移除项目。磁盘文件不会删除。",
          false,
        );
      await projects.remove(id);
      await onRemoved(id);
    }),
  );
}
