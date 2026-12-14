import { workspaceServices } from "@yomni/plugin-sdk/workspace-services";
import { composerSourceContributions } from "@yomni/plugin-sdk/composer-source";
import { activateResourceOwner } from "./resource-source";
import { toolProviderContributions } from "@yomni/plugin-sdk/tool-provider";
import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import type { PluginContext, PluginService } from "@yomni/contracts/plugin";
import type { Project } from "@yomni/contracts";
import { WORKTREE_CATALOG_CONTRACT } from "@yomni/contracts/worktrees";

import { declaredTool, type ToolContext } from "@yomni/plugin-sdk/agent";
import {
  assertServiceCallPermissions,
  type PluginModule,
  type PluginCommandContribution,
} from "@yomni/plugin-sdk";
import { basename, join } from "node:path";
import { lstat } from "node:fs/promises";
import { z } from "zod";
import manifest from "../yomni-manifest.json";
import {
  worktreeNoteLimit,
  worktreeProgressStatuses,
} from "../shared/worktree-progress";
import { WorktreeManager, WorktreeError, friendlyError } from "./worktrees";
import { ComposerSettingsStore } from "./composer-settings";
import { WorkspaceResourceClient } from "@yomni/plugin-sdk/workspace-resources";
import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import { RegisteredWorktrees } from "./registered-worktrees";
import { worktreeEnvironment } from "./environment";
import {
  ProjectWorktreeRoots,
  WorktreeRootUnavailable,
} from "./project-worktree-root";

const worktreeProgressInput = z
  .object({
    id: z.string().uuid(),
    status: z.enum(worktreeProgressStatuses),
    note: z.string().max(worktreeNoteLimit).transform((note) => note.trim()),
  })
  .strict();

export const activate: PluginModule["activate"] = async (host) => {
  workspaceServices(host);
  const manager = new WorktreeManager(
    host.storagePath,
    join(host.storagePath, "interactive-worktrees"),
  );
  const roots = new ProjectWorktreeRoots(
    host.storagePath,
    () => host.services?.projects,
    manager.repositoryIdentity.bind(manager),
  );
  const owned = await activateResourceOwner(host, roots);
  const composerSettings = new ComposerSettingsStore(host.storagePath);
  const resourceHandle = host.services?.workspaceResources;
  const removalHandle = host.services?.workspaceRemovals;
  if (!resourceHandle || !removalHandle)
    throw new WorktreeError(
      "Enable the workspace resource provider before using worktrees.",
    );
  const resources = new WorkspaceResourceClient(
    resourceHandle,
    undefined,
    removalHandle,
  );
  const registered = new RegisteredWorktrees(manager, resources);
  const catalogPermissions = [
    "yomni.worktrees.read",
    "yomni.app-projects.read",
    "yomni.fs.read",
    "yomni.process.spawn",
    "yomni.storage.read",
  ];
  const catalogInput = z.object({ paths: z.array(z.string().min(1)) }).strict();
  const catalog: PluginService = {
    ...WORKTREE_CATALOG_CONTRACT,
    methods: {
      identities: {
        requiredPermissions: catalogPermissions,
        async call(raw, context) {
          assertServiceCallPermissions(context, catalogPermissions, { readOnly: true });
          const { projectId, signal } = context;
          const { paths } = catalogInput.parse(raw);
          if (!projectId) return { bindings: [] };
          const project = (await host.services?.projects?.call(
            "get",
            { id: projectId },
            { projectId, signal },
          )) as Project | undefined;
          if (project?.id !== projectId || project.source !== "local" || isRemotePath(project.path))
            return { bindings: [] };
          return manager.identities(project.path, paths, signal);
        },
      },
    },
  };
  type Snapshot = {
    current?: { resourceId: string; path: string };
    usage: { path: string; sessions: string[]; busy: boolean }[];
  };
  const resourceCall = (
    method: string,
    input: unknown,
    context: ToolContext,
  ) => {
    if (!context.projectId) throw new WorktreeError("请先打开一个项目。");
    const bindings = host.services?.workspaceBindings;
    if (!bindings)
      throw new WorktreeError(
        "Enable the conversation workspace provider before binding or removing conversation worktrees.",
      );
    return bindings.call(method, input, {
      projectId: context.projectId,
      signal: context.signal,
    });
  };
  const snapshot = (paths: string[], context: ToolContext) =>
    resourceCall(
      "snapshot",
      {
        projectId: context.projectId,
        paths,
        ...(context.sessionId ? { sessionId: context.sessionId } : {}),
      },
      context,
    ) as Promise<Snapshot>;
  const workspace = (context: ToolContext) => {
    if (!context.workspacePath || isRemotePath(context.workspacePath))
      throw new WorktreeError("请打开本地 Git 项目后使用工作树。");
    return context.workspacePath;
  };
  const defaults = async (projectId?: string) =>
    Number((await host.config?.read())?.values.workers ?? 1);
  const allocationRoot = (root: string, context: ToolContext) => () =>
    roots.forWorkspace(context.projectId, root, context.signal);
  const projectSetting = (input: unknown, context: ToolContext) => {
    // A project settings dialog can be mounted inside an unscoped workspace.
    const { path, projectId } = input as { path?: string | null; projectId?: string };
    if (context.projectId && projectId && context.projectId !== projectId)
      throw new WorktreeRootUnavailable();
    const id = context.projectId ?? projectId;
    if (!id) throw new WorktreeRootUnavailable();
    return path === undefined
      ? roots.setting(id, context.signal)
      : roots.update(id, path, context.signal);
  };
  const execute = async (
    action: string,
    raw: unknown,
    context: ToolContext,
  ) => {
    const root = workspace(context);
    const input = (raw ?? {}) as Record<string, unknown>;
    if (action === "list") return registered.list(root, context.signal);
    if (action === "create") {
      const created = await registered.create(
        root,
        {
          ...input,
          workers: input.workers ?? (await defaults(context.projectId)),
        },
        context.signal,
        undefined,
        allocationRoot(root, context),
      );
      return created;
    }
    if (typeof input.id !== "string")
      throw new WorktreeError("请选择有效工作树。");
    if (action === "materialize")
      return manager.materialize(root, input.id, context.signal);
    if (action === "checkout") {
      if (typeof input.ref !== "string" || typeof input.detached !== "boolean")
        throw new WorktreeError("请填写分支或提交，并选择检出方式。");
      const entry = (await registered.list(root, context.signal)).entries.find(
        (item) => item.id === input.id,
      );
      const use = entry && (await snapshot([entry.path], context)).usage[0];
      if (use?.busy || (entry && (await resources.busy(entry.resourceId)).busy))
        throw new WorktreeError(
          "仍有对话在此工作树运行，请等待任务结束后再切换分支。",
        );
      return manager.checkout(
        root,
        input.id,
        input.ref,
        input.detached,
        context.signal,
      );
    }
    if (action === "remove") {
      const entry = (await registered.list(root, context.signal)).entries.find(
        (item) => item.id === input.id,
      );
      if (!entry) throw new WorktreeError("工作树不存在，请刷新列表。");
      const target = { projectId: context.projectId, path: entry.path };
      const reservation = await resources.reserveRemoval(entry.resourceId, {
        signal: context.signal,
      });
      try {
        await resourceCall("prepareRemoval", target, context);
        reservation.assertActive();
        const result = await manager.remove(root, input.id, context.signal);
        await resourceCall("finishRemoval", target, context);
        await reservation.finish();
        return result;
      } catch (error) {
        await resourceCall("cancelRemoval", target, context).catch(
          () => undefined,
        );
        throw error;
      } finally {
        reservation.cancel();
      }
    }
    throw new WorktreeError("未知工作树操作。");
  };
  const run = async (action: string, input: unknown, context: ToolContext) => {
    try {
      return await execute(action, input, context);
    } catch (error) {
      console.warn(`Worktree ${action} failed`, error);
      throw new WorktreeError(friendlyError(error));
    } finally {
      if (action !== "list") host.invalidateUi?.();
    }
  };
  const projectCommand = async (
    id: string,
    raw: unknown,
    context: ToolContext,
  ) => {
    if (!context.projectId || !context.sessionId)
      throw new WorktreeError("请打开一个项目会话。");
    const root = workspace(context);
    if (id.endsWith(".load")) {
      // A plain project may live inside a checkout yet contain independent repositories.
      // Git directory discovery would otherwise enumerate and register the ancestor's worktrees.
      const marker = await lstat(join(root, ".git")).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      const plain = { workspace: basename(root), repository: false, entries: [], branches: [],
        settings: { enabled: false, ref: "HEAD" } };
      if (!marker?.isDirectory() && !marker?.isFile()) return plain;
      let listed: Awaited<ReturnType<RegisteredWorktrees["list"]>>;
      try {
        listed = await registered.list(root, context.signal, context.projectId);
      } catch (error) {
        if (/not a git repository/i.test(String(error)))
          return plain;
        throw error;
      }
      const current = await snapshot(
        listed.entries.map((item) => item.path),
        context,
      );
      const active = listed.entries.find(item => item.resourceId === current.current?.resourceId);
      return {
        ...listed,
        workspace: active?.name ?? basename(root),
        repository: true,
        settings: await composerSettings.read(context.projectId),
        current: current.current?.resourceId,
      };
    }
    if (id === "yomni.worktrees.project.progress.update") {
      const { id: worktreeId, ...progress } = worktreeProgressInput.parse(raw);
      return manager.updateProgress(
        root,
        context.projectId,
        worktreeId,
        progress,
        context.signal,
      );
    }
    const input = raw as { id?: string; ref?: string };
    if (input.id === "new" || input.id === "local") {
      const refs = await manager.listBranches(root, context.signal);
      if (
        input.ref &&
        input.ref !== "HEAD" &&
        !refs.branches.includes(input.ref)
      )
        throw new WorktreeError("分支已变化，请刷新后重新选择。");
      if (input.id === "local")
        await resourceCall(
          "bind",
          {
            projectId: context.projectId,
            sessionId: context.sessionId,
            resource: null,
          },
          context,
        );
      await composerSettings.update(context.projectId, {
        enabled: input.id === "new",
        ...(input.ref ? { ref: input.ref } : {}),
      });
    } else {
      const selected = (
        await registered.list(root, context.signal)
      ).entries.find(
        (item) =>
          item.id === input.id && ["ready", "external"].includes(item.state),
      );
      if (!selected) throw new WorktreeError("工作树不可用，请刷新列表。");
      await resourceCall(
        "bind",
        {
          projectId: context.projectId,
          sessionId: context.sessionId,
          resource: { resourceId: selected.resourceId, path: selected.path },
        },
        context,
      );
      await composerSettings.update(context.projectId, { enabled: false });
    }
    host.invalidateUi?.();
    return { selected: true };
  };
  return composerSourceContributions(
    host,
    agentSupportContributions(
      host,
      toolProviderContributions(host, {
        ...owned,
        services: { ...owned.services, [WORKTREE_CATALOG_CONTRACT.contract]: catalog },
        slotContributions: manifest.declarations.consumes.slots,
        composer: [
          {
            id: "yomni.worktrees.workspace-preparation",
            kind: "action",
            title: "新建工作树",
            configurationUiId: "yomni.worktrees.environment",
            requiredPermissions: [
              "yomni.fs.read",
              "yomni.fs.write",
              "yomni.process.spawn",
              "yomni.storage.read",
              "yomni.storage.write",
            ],
            execute: async () => [],
            workspacePreparation: {
              async plan(context) {
                if (
                  !context.projectId ||
                  !context.workspacePath ||
                  isRemotePath(context.workspacePath)
                )
                  return undefined;
                const settings = await composerSettings.read(context.projectId);
                return settings.enabled &&
                  (await manager.isRepository(
                    context.workspacePath,
                    context.signal,
                  ))
                  ? { title: "正在创建工作树", completedTitle: "已创建工作树" }
                  : undefined;
              },
              async prepare(context, report) {
                if (!context.projectId)
                  throw new WorktreeError("请先打开本地 Git 项目。");
                const root = workspace(context);
                const settings = await composerSettings.read(context.projectId);
                if (!settings.enabled)
                  throw new WorktreeError("新建工作树已关闭，请重新发送。");
                const created = await registered.create(
                  root,
                  {
                    name: "对话工作树",
                    ref: settings.ref,
                    mode: "full",
                    workers: await defaults(context.projectId),
                  },
                  context.signal,
                  report,
                  allocationRoot(root, context),
                );
                host.invalidateUi?.();
                return { resourceId: created.resourceId, path: created.path };
              },
            },
          },
        ],
        commands: manifest.declarations.provides.commands.map(
          (definition) =>
            ({
              ...definition,
              visibility: definition.visibility,
              run: (input, execution) =>
                definition.id.startsWith("yomni.worktrees.root.")
                  ? projectSetting(input, execution.context)
                  : definition.id.startsWith("yomni.worktrees.project.")
                    ? projectCommand(
                        definition.id,
                        input,
                        execution.context,
                      ).catch((error) => {
                        console.warn("Worktree project entry", error);
                        throw new WorktreeError(friendlyError(error));
                      })
                    : run(
                        definition.id.slice("yomni.worktrees.".length),
                        input,
                        execution.context,
                      ),
            }) as PluginCommandContribution,
        ),
        tools: manifest.tools.map((definition) => ({
          definition: declaredTool(manifest, definition.id),
          async prepare(input) {
            return { input, preview: input, executionTimeoutMs: 600000 };
          },
          execute: (input, context) =>
            run(definition.id.slice("worktrees_".length), input, context),
        })),
        renderers: [worktreeEnvironment(manager, composerSettings)],
      }),
    ),
  );
};
