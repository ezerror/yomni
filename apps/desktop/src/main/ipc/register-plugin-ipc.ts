import type { SkillInstaller } from "../extensions/skill-installer";
import { dialog, ipcMain } from "electron";
import { z } from "zod";
import type { PluginService } from "../plugins/plugin-service";
import type { ProjectService } from "../projects/project-service";
import { EnableTickets } from "../plugins/enable-tickets";
import { HostError } from "../infrastructure/host-error";
import { hostIpcResult } from "./host-ipc-result";
import type { PluginRevisionService } from "../plugins/plugin-revision-service";
import { RevisionError } from "../plugins/plugin-revisions";
import {
  marketSourceSchema,
  type PluginMarket,
} from "../plugins/plugin-market";

const idSchema = z
  .string()
  .regex(/^[a-z][a-z0-9.-]+$/)
  .max(120);
export function registerPluginIpc(
  plugins: PluginService,
  projects: ProjectService,
  installer?: SkillInstaller,
  revisions?: PluginRevisionService,
  market?: PluginMarket,
): void {
  const tickets = new EnableTickets();
  const marketService = () => {
    if (!market) throw new Error("Plugin market unavailable");
    return market;
  };
  ipcMain.handle("plugins:market:installation-progress", () =>
    marketService().installationProgress(),
  );
  ipcMain.handle("plugins:market:package-preparation", () =>
    marketService().packagePreparation(),
  );
  ipcMain.handle("plugins:market:cancel-package-preparation", () =>
    hostIpcResult(() => marketService().cancelPackagePreparation()),
  );
  ipcMain.handle("plugins:market:snapshot", (_event, value: unknown) =>
    marketService().snapshot(z.boolean().optional().parse(value)),
  );
  ipcMain.handle("plugins:market:configure", (_event, value: unknown) =>
    hostIpcResult(() =>
      marketService().configure(marketSourceSchema.parse(value)),
    ),
  );
  ipcMain.handle("plugins:market:add-package", (_event, input: unknown) =>
    hostIpcResult(() =>
      marketService().addPackage(z.string().max(340).parse(input)),
    ),
  );
  ipcMain.handle("plugins:market:cancel-pending", () =>
    hostIpcResult(() => marketService().cancelPending()),
  );
  ipcMain.handle("plugins:market:apply-pending-now", () =>
    hostIpcResult(() => marketService().applyPendingNow()),
  );
  ipcMain.handle("plugins:market:check-updates", () =>
    hostIpcResult(() => marketService().checkUpdates()),
  );
  const selection = z
    .object({ id: idSchema, digest: z.string().regex(/^[a-f0-9]{64}$/) })
    .strict();
  ipcMain.handle("plugins:market:plan-install", (_event, input: unknown) =>
    hostIpcResult(() => {
      const value = selection.parse(input);
      return marketService().planInstall(value.id, value.digest);
    }),
  );
  ipcMain.handle("plugins:market:confirm-install", (_event, input: unknown) =>
    hostIpcResult(() =>
      marketService().confirmInstall(z.string().uuid().parse(input)),
    ),
  );
  ipcMain.handle("plugins:market:discard-plan", (_event, input: unknown) =>
    hostIpcResult(() =>
      marketService().discardInstallPlan(z.string().uuid().parse(input)),
    ),
  );
  ipcMain.handle("plugins:market:rollback", (_event, input: unknown) =>
    hostIpcResult(() => {
      const value = selection.parse(input);
      return marketService().rollback(value.id, value.digest);
    }),
  );
  ipcMain.handle("plugins:market:versions", (_event, input: unknown) =>
    hostIpcResult(() => {
      const id = idSchema.safeParse(input);
      if (!id.success)
        throw new HostError(
          "INVALID_STATE",
          "plugin-market",
          "Invalid plugin id",
          false,
        );
      return marketService().versions(id.data);
    }),
  );
  ipcMain.handle("plugins:market:import", () =>
    hostIpcResult(async () => {
      const result = await dialog.showOpenDialog({
        properties: ["openFile"],
        filters: [{ name: "PAL npm / offline plugin", extensions: ["tgz"] }],
      });
      if (!result.canceled && result.filePaths[0])
        return await marketService().importFile(result.filePaths[0]);
    }),
  );
  const revisionService = () => {
    if (!revisions) throw new Error("Revision service unavailable");
    return revisions;
  };
  const revisionResult = <T>(operation: () => Promise<T>) =>
    hostIpcResult(async () => {
      try {
        return await operation();
      } catch (error) {
        if (error instanceof RevisionError)
          throw new HostError(
            error.code,
            "plugin-revision",
            error.message,
            error.retryable,
            error,
          );
        throw error;
      }
    });
  ipcMain.handle("plugins:revisions:prepare", (_event, input: unknown) =>
    revisionResult(() => {
      const value = z
        .object({
          sources: z
            .record(z.string().max(8 * 1024 * 1024))
            .refine((files) => Object.keys(files).length <= 512),
          parent: z.string().uuid().optional(),
        })
        .strict()
        .parse(input);
      return revisionService().prepare({
        sources: value.sources,
        ...(value.parent ? { parent: value.parent } : {}),
      });
    }),
  );
  ipcMain.handle("plugins:revisions:list", (_event, input: unknown) =>
    revisionResult(() => {
      const id = idSchema.safeParse(input);
      if (!id.success)
        throw new HostError(
          "INVALID_STATE",
          "plugin-revision",
          "Invalid plugin id",
          false,
        );
      return revisionService().list(id.data);
    }),
  );
  ipcMain.handle("plugins:revisions:install", (_event, input: unknown) =>
    revisionResult(() =>
      revisionService().install(z.string().uuid().parse(input)),
    ),
  );
  ipcMain.handle("plugins:revisions:replace", (_event, input: unknown) =>
    revisionResult(() =>
      revisionService().replace(z.string().uuid().parse(input)),
    ),
  );
  ipcMain.handle("plugins:revisions:preview", (_event, input: unknown) =>
    revisionResult(() =>
      revisionService().preview(z.string().uuid().parse(input)),
    ),
  );
  ipcMain.handle("plugins:revisions:previews", (_event, input: unknown) =>
    revisionResult(() => {
      const id = z.string().uuid().safeParse(input);
      if (!id.success)
        throw new HostError(
          "INVALID_STATE",
          "plugin-revision",
          "Invalid revision id",
          false,
        );
      return revisionService().previews(id.data);
    }),
  );
  ipcMain.handle("plugins:background-tasks", () => plugins.backgroundTasks());
  ipcMain.handle("plugins:background-failures", () =>
    plugins.backgroundFailures(),
  );
  ipcMain.handle("plugins:dismiss-background-failure", (_event, id: unknown) =>
    plugins.dismissBackgroundFailure(z.string().min(1).max(200).parse(id)),
  );
  ipcMain.handle("plugins:settings", async (_event, input: unknown) => {
    if (input === null || typeof input === "string")
      return plugins.settingsList(input === null ? null : project(input));
    const scope = z
      .object({
        projectId: z.string().nullable(),
        sessionId: z.string().uuid().optional(),
      })
      .strict()
      .parse(input);
    if (scope.projectId !== null) project(scope.projectId);
    return plugins.settingsList(scope.projectId, scope.sessionId);
  });
  const configScope = z
    .object({
      id: idSchema,
      projectId: z.string().min(1).max(80).nullable(),
      sessionId: z.string().uuid().optional(),
    })
    .strict();
  ipcMain.handle("plugins:config", (_event, input: unknown) =>
    hostIpcResult(() => {
      const value = configScope.parse(input);
      if (value.projectId !== null) project(value.projectId);
      return plugins.config.fresh(value.id, value.projectId, value.sessionId);
    }),
  );
  ipcMain.handle("plugins:save-config", (_event, input: unknown) => {
    return hostIpcResult(async () => {
      const value = configScope
        .extend({
          revision: z.number().int().nonnegative(),
          overrides: z
            .record(
              z.union([z.string().max(4000), z.boolean(), z.number().finite()]),
            )
            .refine((v) => Object.keys(v).length <= 40),
        })
        .parse(input);
      if (value.projectId !== null) project(value.projectId);
      await plugins.updateConfig(value);
    });
  });
  const changeSchema = z
    .object({
      id: idSchema,
      projectId: z.string().nullable(),
      enabled: z.boolean().nullable(),
      sessionId: z.string().uuid().optional(),
      token: z.string().uuid().optional(),
    })
    .strict();
  const resolveChange = (input: unknown) => {
    const value = changeSchema.parse(input);
    if (value.projectId !== null) project(value.projectId);
    const item = plugins
      .list(
        value.projectId ?? "",
        value.projectId === null ? undefined : value.sessionId,
      )
      .plugins.find((entry) => entry.manifest.id === value.id);
    if (!item)
      throw new HostError(
        "NOT_FOUND",
        "plugin-catalog",
        "Plugin not found",
        false,
      );
    if (value.projectId !== null && item.manifest.activationScope === "global")
      throw new HostError(
        "INVALID_STATE",
        "plugin-scope",
        "This plugin can only be enabled or disabled globally",
        false,
      );
    return { value, item };
  };
  const binding = (
    sender: number,
    value: z.infer<typeof changeSchema>,
    manifest: unknown,
  ) =>
    JSON.stringify([
      sender,
      value.id,
      value.projectId,
      value.sessionId,
      value.enabled,
      manifest,
    ]);
  ipcMain.handle("plugins:prepare-enable", (event, input: unknown) =>
    hostIpcResult(() => {
      const { value, item } = resolveChange(input);
      return {
        token: tickets.issue(
          binding(event.sender.id, value, [
            item.manifest,
            item.package?.digest,
          ]),
        ),
        manifest: item.manifest,
      };
    }),
  );
  ipcMain.handle("plugins:import-skill", (_event, input: unknown) =>
    hostIpcResult(async () => {
      const request =
        typeof input === "object" && input !== null
          ? z
              .object({
                defaultPath: z.string().min(1).max(4000).optional(),
                scope: z
                  .object({
                    projectId: z.string().min(1).max(80).nullable(),
                    sessionId: z.string().uuid().optional(),
                  })
                  .strict(),
              })
              .strict()
              .parse(input)
          : undefined;
      const parsed = z
        .string()
        .min(1)
        .max(4000)
        .optional()
        .safeParse(request ? request.defaultPath : input);
      if (!parsed.success)
        throw new HostError(
          "INVALID_STATE",
          "skill-import",
          "Invalid skill source path",
          false,
        );
      const result = await dialog.showOpenDialog({
        ...(parsed.data ? { defaultPath: parsed.data } : {}),
        properties: ["openFile"],
        filters: [{ name: "Skill Markdown / ZIP", extensions: ["md", "zip"] }],
      });
      if (!result.canceled && result.filePaths[0]) {
        if (!installer)
          return plugins.importDirectory(result.filePaths[0], "skill");
        const signal = AbortSignal.timeout(180_000);
        const resolved = await installer.resolve(
          { source: result.filePaths[0] },
          signal,
        );
        for (const plan of resolved.plans ?? [])
          await installer.install(
            plan.id,
            request ? request.scope.projectId : projects.snapshot().activeId,
            signal,
            "disabled",
            request?.scope.sessionId,
          );
      }
    }),
  );
  const project = (input: unknown) =>
    projects.get(z.string().min(1).max(80).parse(input)).id;
  const fileScopeSchema = z
    .object({ owner: idSchema, projectId: z.string().min(1).max(80) })
    .strict();
  ipcMain.handle("plugins:file-access:list", (_event, input: unknown) => {
    const scope = fileScopeSchema.parse(input);
    return plugins.fileAccessList(scope.owner, project(scope.projectId));
  });
  ipcMain.handle(
    "plugins:file-access:choose",
    async (_event, input: unknown) => {
      const scope = fileScopeSchema.extend({ write: z.boolean() }).parse(input);
      const projectId = project(scope.projectId);
      const selected = await dialog.showOpenDialog({
        title: `${scope.owner}：授权${scope.write ? "读取和修改" : "只读"}此目录及子目录（当前项目）`,
        properties: ["openDirectory"],
      });
      if (!selected.canceled && selected.filePaths[0])
        await plugins.fileAccessAdd(
          scope.owner,
          projectId,
          selected.filePaths[0],
          scope.write,
        );
    },
  );
  ipcMain.handle("plugins:file-access:remove", (_event, input: unknown) => {
    const scope = z
      .object({ owner: idSchema, id: z.string().uuid() })
      .strict()
      .parse(input);
    return plugins.fileAccessRemove(scope.owner, scope.id);
  });
  ipcMain.handle("plugins:list", (_event, input: unknown) => {
    if (input === null) return plugins.readCatalog("");
    if (typeof input === "string") return plugins.readCatalog(project(input));
    const scope = z
      .object({
        projectId: z.string().nullable(),
        sessionId: z.string().uuid().optional(),
        refresh: z.boolean().optional(),
      })
      .strict()
      .parse(input);
    return plugins.readCatalog(
      scope.projectId === null ? "" : project(scope.projectId),
      scope.sessionId,
      scope.refresh,
    );
  });
  ipcMain.handle("plugins:theme-background", (_event, input: unknown) => {
    const request = z
      .object({ id: idSchema, projectId: z.string().min(1).max(80) })
      .strict()
      .parse(input);
    return plugins.themeBackground(
      request.id,
      projects.get(request.projectId).id,
    );
  });
  ipcMain.handle("plugins:host-injection", (_event, input: unknown) => {
    const request = z
      .object({ id: idSchema, projectId: z.string().min(1).max(80) })
      .strict()
      .parse(input);
    return plugins.hostInjection(
      request.id,
      projects.get(request.projectId).id,
    );
  });
  ipcMain.handle("plugins:translations", (_event, input: unknown) =>
    plugins.translations(project(input)),
  );
  ipcMain.handle("plugins:import", () =>
    hostIpcResult(async () => {
      const result = await dialog.showOpenDialog({
        properties: ["openDirectory"],
      });
      if (!result.canceled && result.filePaths[0])
        await plugins.importDirectory(result.filePaths[0]);
    }),
  );
  ipcMain.handle("plugins:set-enabled", (event, input: unknown) =>
    hostIpcResult(async () => {
      const { value, item } = resolveChange(input);
      if (
        (value.enabled ?? item.globalEnabled) &&
        item.manifest.kind !== "skill" &&
        !item.granted
      )
        tickets.consume(
          value.token,
          binding(event.sender.id, value, [
            item.manifest,
            item.package?.digest,
          ]),
        );
      await plugins.setEnabled(
        value.id,
        value.projectId,
        value.enabled,
        undefined,
        undefined,
        value.sessionId,
      );
    }),
  );
  ipcMain.handle("plugins:remove", (_event, input: unknown) =>
    hostIpcResult(async () => {
      const id = idSchema.parse(input);
      await plugins.uninstall(id);
      await market
        ?.forgetPackage(id)
        .catch((cause) => console.warn("[Plugin cache]", cause));
    }),
  );
  ipcMain.handle("plugins:reimport-changed-id", (_event, input: unknown) =>
    hostIpcResult(() => plugins.reimportChangedId(idSchema.parse(input))),
  );
}
