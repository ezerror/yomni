import { workspaceServices } from "@anypal/plugin-sdk/workspace-services";
import { composerSourceContributions } from "@anypal/plugin-sdk/composer-source";
import { activateResourceOwner } from "./resource-source";
import { toolProviderContributions } from "@anypal/plugin-sdk/tool-provider";
import { agentSupportContributions } from "@anypal/plugin-sdk/agent-support-provider";
import type { PluginContext } from "@anypal/contracts/plugin";

import { declaredTool, type ToolContext } from "@anypal/plugin-sdk/agent";
import {
  type PluginModule,
  type PluginCommandContribution,
} from "@anypal/plugin-sdk";
import { basename, join } from "node:path";
import manifest from "../pal-manifest.json";
import { WorktreeManager, WorktreeError, friendlyError } from "./worktrees";
import { ComposerSettingsStore } from "./composer-settings";
import { WorkspaceResourceClient } from "@anypal/plugin-sdk/workspace-resources";
import { RegisteredWorktrees } from "./registered-worktrees";

export const activate: PluginModule["activate"] = async (host) => {
  workspaceServices(host);
  const owned = await activateResourceOwner(host);
  const manager = new WorktreeManager(
    host.storagePath,
    join(host.storagePath, "interactive-worktrees"),
  );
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
  const environmentScreen = new Map<string, "main" | "branches">();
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
    if (!context.workspacePath)
      throw new WorktreeError("请打开本地 Git 项目后使用工作树。");
    return context.workspacePath;
  };
  const defaults = async (projectId?: string) =>
    Number((await host.config?.read())?.values.workers ?? 1);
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
      let listed: Awaited<ReturnType<RegisteredWorktrees["list"]>>;
      try {
        listed = await registered.list(root, context.signal);
      } catch (error) {
        if (/not a git repository/i.test(String(error)))
          return {
            workspace: basename(root),
            repository: false,
            entries: [],
            branches: [],
            settings: { enabled: false, ref: "HEAD" },
          };
        throw error;
      }
      const current = await snapshot(
        listed.entries.map((item) => item.path),
        context,
      );
      return {
        ...listed,
        workspace: basename(root),
        repository: true,
        settings: await composerSettings.read(context.projectId),
        current: current.current?.resourceId,
      };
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
        slotContributions: manifest.declarations.consumes.slots,
        composer: [
          {
            id: "pal.worktrees.workspace-preparation",
            kind: "action",
            title: "新建工作树",
            configurationUiId: "pal.worktrees.environment",
            requiredPermissions: [
              "pal.fs.read",
              "pal.fs.write",
              "pal.process.spawn",
              "pal.storage.read",
              "pal.storage.write",
            ],
            execute: async () => [],
            workspacePreparation: {
              async plan(context) {
                if (!context.projectId || !context.workspacePath)
                  return undefined;
                const settings = await composerSettings.read(context.projectId);
                return settings.enabled
                  ? { title: "正在创建工作树", completedTitle: "已创建工作树" }
                  : undefined;
              },
              async prepare(context, report) {
                if (!context.projectId)
                  throw new WorktreeError("请先打开本地 Git 项目。");
                const settings = await composerSettings.read(context.projectId);
                if (!settings.enabled)
                  throw new WorktreeError("新建工作树已关闭，请重新发送。");
                const created = await registered.create(
                  workspace(context),
                  {
                    name: "对话工作树",
                    ref: settings.ref,
                    mode: "full",
                    workers: await defaults(context.projectId),
                  },
                  context.signal,
                  report,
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
                definition.id.startsWith("pal.worktrees.project.")
                  ? projectCommand(
                      definition.id,
                      input,
                      execution.context,
                    ).catch((error) => {
                      console.warn("Worktree project entry", error);
                      throw new WorktreeError(friendlyError(error));
                    })
                  : run(
                      definition.id.slice("pal.worktrees.".length),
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
        ui: [
          {
            id: "pal.worktrees.environment",
            slot: "pal.composer.environment",
            requiredPermissions: [
              "pal.fs.read",
              "pal.process.spawn",
              "pal.storage.read",
              "pal.storage.write",
            ],
            actions: ["toggle", "branches", "select-branch", "back"],
            readOnlyActions: [],
            async render(_request, context) {
              if (!context.projectId)
                throw new WorktreeError("请先打开一个项目。");
              const settings = await composerSettings.read(context.projectId);
              const branch =
                settings.ref === "HEAD"
                  ? await manager.currentBranch(
                      workspace(context),
                      context.signal,
                    )
                  : settings.ref;
              const screen = environmentScreen.get(context.projectId) ?? "main";
              const listed =
                screen === "branches"
                  ? await manager.listBranches(
                      workspace(context),
                      context.signal,
                    )
                  : undefined;
              const localBranches =
                listed?.branches.filter(
                  (value) => !listed.remoteBranches.includes(value),
                ) ?? [];
              const choices =
                localBranches.length || listed?.remoteBranches.length
                  ? localBranches.map((value) => ({
                      label: value,
                      value,
                      icon: "branch" as const,
                    }))
                  : [{ label: branch, value: "HEAD", icon: "branch" as const }];
              return {
                title: "配置本地环境",
                badge: settings.enabled ? `新建工作树 · ${branch}` : "此计算机",
                children:
                  screen === "branches"
                    ? [
                        {
                          type: "choice-list" as const,
                          title: "分支",
                          backAction: "back",
                          searchPlaceholder: "搜索分支...",
                          action: "select-branch",
                          selectedValue: choices.some(
                            (option) => option.value === settings.ref,
                          )
                            ? settings.ref
                            : branch,
                          groups: [
                            {
                              options:
                                listed?.remoteBranches.map((value) => ({
                                  label: value,
                                  value,
                                  icon: "branch" as const,
                                })) ?? [],
                            },
                            { label: "本地分支", options: choices },
                          ],
                        },
                      ]
                    : [
                        {
                          type: "toggle" as const,
                          label: "新建工作树",
                          checked: settings.enabled,
                          action: "toggle",
                          icon: "worktree" as const,
                        },
                        {
                          type: "configuration-link" as const,
                          label: "分支",
                          value: branch,
                          action: "branches",
                          icon: "branch" as const,
                        },
                      ],
              };
            },
            async act(action, context) {
              if (!context.projectId)
                throw new WorktreeError("请先打开一个项目。");
              if (action.id === "toggle")
                await composerSettings.update(context.projectId, {
                  enabled: action.value === "true",
                });
              else if (action.id === "branches")
                environmentScreen.set(context.projectId, "branches");
              else if (action.id === "back")
                environmentScreen.set(context.projectId, "main");
              else if (action.id === "select-branch") {
                const listed = await manager.listBranches(
                  workspace(context),
                  context.signal,
                );
                if (
                  !action.value ||
                  (action.value !== "HEAD" &&
                    !listed.branches.includes(action.value))
                )
                  throw new WorktreeError("所选分支已变化，请刷新后重试。");
                await composerSettings.update(context.projectId, {
                  ref: action.value,
                });
                environmentScreen.set(context.projectId, "main");
              }
            },
          },
        ],
      }),
    ),
  );
};
