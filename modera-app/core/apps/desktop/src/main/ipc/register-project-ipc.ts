import { dialog, ipcMain, shell } from "electron";
import { z } from "zod";
import type { ProjectService } from "../projects/project-service";
import type { PluginService } from "../plugins/plugin-service";
import type { ProjectRemovalService } from "../services/project-removal-service";
import { hostIpcResult } from "./host-ipc-result";

const idSchema = z.string().min(1).max(80);
export function registerProjectIpc(
  projects: ProjectService,
  plugins: PluginService,
  removal: ProjectRemovalService,
): void {
  ipcMain.handle("projects:list", () => projects.snapshot());
  ipcMain.handle("projects:openers", (_event, input: unknown) => {
    const { projectId } = z
      .object({ projectId: idSchema })
      .strict()
      .parse(input);
    // Openers follow the project's own enablement, so the list is resolved per
    // project. An unknown project is rejected here rather than silently empty.
    return projects.get(projectId).source === "ssh"
      ? []
      : plugins.listOpeners(projectId);
  });
  ipcMain.handle("projects:open-with", async (_event, input: unknown) => {
    const { id, opener } = z
      .object({ id: idSchema, opener: idSchema })
      .strict()
      .parse(input);
    const project = projects.get(id);
    if (project.source === "ssh")
      throw new Error("远程项目请在 Modera 的文件面板中打开");
    // The directory always comes from the host's own project record. The renderer
    // only names an opener; it never supplies a path or a command.
    await projects.assertLocalDirectory(id);
    if (!(await plugins.openProjectWith(opener, project.path, project.id)))
      throw new Error("Editor unavailable");
  });
  ipcMain.handle("projects:reveal", async (_event, input: unknown) => {
    if (projects.get(idSchema.parse(input)).source === "ssh")
      throw new Error("远程目录不能在本机文件管理器中打开");
    await projects.assertLocalDirectory(idSchema.parse(input));
    const error = await shell.openPath(
      projects.get(idSchema.parse(input)).path,
    );
    if (error) throw new Error(error);
  });
  ipcMain.handle("projects:relocate", (_event, input: unknown) =>
    hostIpcResult(async () => {
      const id = idSchema.parse(input);
      if (projects.get(id).source !== "local")
        throw new Error("只能重新选择本地项目的文件夹");
      const result = await dialog.showOpenDialog({
        title: "重新选择项目文件夹",
        properties: ["openDirectory"],
      });
      if (result.canceled || !result.filePaths[0]) return false;
      await projects.relocate(id, result.filePaths[0]);
      return true;
    }),
  );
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
    hostIpcResult(() => removal.remove(idSchema.parse(input))),
  );
}
