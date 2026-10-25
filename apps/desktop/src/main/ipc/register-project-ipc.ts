import { dialog, ipcMain } from "electron";
import { z } from "zod";
import type { Project } from "@anypal/contracts";
import { hostIpcResult } from "./host-ipc-result";

const idSchema = z.string().min(1).max(80);
export type ProjectServiceCall = (
  alias: "projects" | "projectOperations",
  method: string,
  input: unknown,
  projectId?: string,
) => Promise<unknown>;

/** IPC supplies transport and native pickers; catalog behavior belongs to its provider. */
export function registerProjectIpc(call: ProjectServiceCall): void {
  ipcMain.handle("projects:list", () => call("projects", "list", {}));
  ipcMain.handle("projects:openers", (_event, input: unknown) => {
    const { projectId } = z
      .object({ projectId: idSchema })
      .strict()
      .parse(input);
    return call("projects", "openers", { id: projectId }, projectId);
  });
  ipcMain.handle("projects:open-with", (_event, input: unknown) => {
    const value = z
      .object({ id: idSchema, opener: idSchema })
      .strict()
      .parse(input);
    return call("projectOperations", "openWith", value, value.id);
  });
  ipcMain.handle("projects:reveal", (_event, input: unknown) => {
    const id = idSchema.parse(input);
    return call("projectOperations", "reveal", { id }, id);
  });
  ipcMain.handle("projects:relocate", (_event, input: unknown) =>
    hostIpcResult(async () => {
      const id = idSchema.parse(input);
      const project = (await call("projects", "get", { id }, id)) as Project;
      if (project.source !== "local")
        throw new Error("只能重新选择本地项目的文件夹");
      const result = await dialog.showOpenDialog({
        title: "重新选择项目文件夹",
        properties: ["openDirectory"],
      });
      if (result.canceled || !result.filePaths[0]) return false;
      await call(
        "projectOperations",
        "relocate",
        { id, path: result.filePaths[0] },
        id,
      );
      return true;
    }),
  );
  ipcMain.handle("projects:import", async () => {
    const result = await dialog.showOpenDialog({
      properties: ["openDirectory"],
    });
    if (!result.canceled && result.filePaths[0])
      await call("projectOperations", "importDirectory", {
        path: result.filePaths[0],
      });
  });
  ipcMain.handle("projects:create", async (_event, input: unknown) => {
    const name = z.string().trim().min(1).max(80).parse(input);
    const result = await dialog.showOpenDialog({
      properties: ["openDirectory"],
    });
    if (!result.canceled && result.filePaths[0])
      await call("projectOperations", "createDirectory", {
        parent: result.filePaths[0],
        name,
      });
  });
  ipcMain.handle("projects:select", (_event, input: unknown) =>
    hostIpcResult(() => {
      const id = idSchema.parse(input);
      return call("projectOperations", "select", { id }, id);
    }),
  );
  ipcMain.handle("projects:rename", (_event, input: unknown) => {
    const value = z
      .object({ id: idSchema, name: z.string().trim().min(1).max(80) })
      .strict()
      .parse(input);
    return hostIpcResult(() =>
      call("projectOperations", "rename", value, value.id),
    );
  });
  ipcMain.handle("projects:remove", (_event, input: unknown) =>
    hostIpcResult(() => {
      const id = idSchema.parse(input);
      return call("projectOperations", "remove", { id }, id);
    }),
  );
}
