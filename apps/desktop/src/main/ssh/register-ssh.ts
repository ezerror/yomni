import { BrowserWindow, ipcMain } from "electron";
import { z } from "zod";
import {
  workspaceUri,
  basename,
  remotePath,
} from "@anypal/plugin-sdk/workspace-path";
import type { ProjectAccess as ProjectService } from "../projects/project-client";
import type { SshService } from "./ssh-service";

export const sshProfileSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    host: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .refine((value) => !/[\s\0/\\]/.test(value) && !value.startsWith("-")),
    port: z.number().int().min(1).max(65535),
    username: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .refine((value) => !/[\s\0]/.test(value)),
    authMethod: z.enum(["password", "privateKey", "agent"]),
    privateKeyPath: z.string().max(4096).optional(),
    secret: z.string().max(8192).optional(),
    saveSecret: z.boolean().optional(),
    jumpHost: z.string().trim().max(255).optional(),
    jumpProfileId: z.string().uuid().optional(),
    forwardAgent: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.authMethod === "privateKey" && !value.privateKeyPath?.trim())
      context.addIssue({
        code: "custom",
        message: "请选择私钥文件",
        path: ["privateKeyPath"],
      });
  });
const id = z.string().uuid();
export function registerSsh(
  service: SshService,
  projects: ProjectService,
  connected: () => Promise<void> = async () => {},
) {
  const handle = (name: string, action: (input: unknown) => unknown) =>
    ipcMain.handle(`ssh:${name}`, (event, input: unknown) => {
      if (
        !BrowserWindow.fromWebContents(event.sender) ||
        event.senderFrame !== event.sender.mainFrame
      )
        throw new Error("Host window required");
      return action(input);
    });
  handle("list", () => service.list());
  handle("save", (input) => {
    const parsed = z
      .object({ input: sshProfileSchema, id: id.optional() })
      .strict()
      .parse(input);
    const previous =
      parsed.id && service.list().find((profile) => profile.id === parsed.id);
    if (
      previous &&
      projects
        .snapshot()
        .items.some((project) =>
          project.path.startsWith(`ssh://${parsed.id}/`),
        ) &&
      (previous.host !== parsed.input.host ||
        previous.port !== parsed.input.port ||
        previous.username !== parsed.input.username)
    ) {
      throw new Error(
        "此连接已有远程项目。请新建连接，避免把已有对话绑定到另一台服务器或用户。",
      );
    }
    return service.save(parsed.input, parsed.id);
  });
  handle("connect", async (input) => {
    const parsed = z
      .object({ id, secret: z.string().max(8192).optional() })
      .strict()
      .parse(input);
    await service.connect(parsed.id, parsed.secret);
    await connected();
  });
  handle("disconnect", (input) => service.disconnect(id.parse(input)));
  handle("remove", (input) => {
    const profileId = id.parse(input);
    if (
      projects
        .snapshot()
        .items.some((project) => project.path.startsWith(`ssh://${profileId}/`))
    )
      throw new Error(
        "请先从侧栏移除使用此连接的远程项目；移除项目不会删除服务器文件",
      );
    return service.remove(profileId);
  });
  handle("import-config", (input) =>
    service.importConfig(z.string().trim().min(1).max(255).parse(input)),
  );
  handle("add-project", async (input) => {
    const parsed = z
      .object({ id, path: z.string().trim().min(1).max(4096).startsWith("/") })
      .strict()
      .parse(input);
    await service.connect(parsed.id);
    const uri = (await service.file("realpath", [
      workspaceUri(parsed.id, parsed.path),
    ])) as string;
    const info = (await service.file("stat", [uri])) as {
      isDirectory(): boolean;
    };
    if (!info.isDirectory()) throw new Error("请选择服务器上的目录");
    const profile = service.list().find((item) => item.id === parsed.id)!;
    await projects.importDirectory(
      uri,
      `${basename(uri) || "/"} · ${profile.name}`.slice(0, 80),
    );
  });
  handle("browse", async (input) => {
    const parsed = z
      .object({
        id,
        path: z.string().min(1).max(4096).startsWith("/").optional(),
      })
      .strict()
      .parse(input);
    await service.connect(parsed.id);
    const uri = (await service.file("realpath", [
      workspaceUri(parsed.id, parsed.path ?? "/~"),
    ])) as string;
    const entries = (await service.file("readdir", [
      uri,
      { withFileTypes: true },
    ])) as { name: string; isDirectory(): boolean }[];
    return {
      path: remotePath(uri).path,
      directories: entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort(),
    };
  });
}
