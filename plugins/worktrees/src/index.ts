import { declaredTool, type PluginModule, type PluginCommandContribution, type ToolContext } from "@anypal/plugin-sdk";
import { join, resolve } from "node:path";
import manifest from "../pal-manifest.json";
import { WorktreeManager, WorktreeError, friendlyError, type ViewEntry } from "./worktrees";
import { ComposerSettingsStore } from "./composer-settings";

export interface PanelData {
  entries: (Omit<ViewEntry, "path"> & { resourceId?: string; current: boolean; usedCount: number; busy: boolean })[];
  branches: string[]; workers: number; hasSession: boolean; currentResourceId?: string; openSessionId?: string;
  job?: { label: string; state: "running" | "done" | "error"; message?: string; elapsedMs: number };
  error?: string;
}
export const activate: PluginModule["activate"] = async host => {
  const samePath = (left: string, right: string) => process.platform === "win32"
    ? resolve(left).toLowerCase() === resolve(right).toLowerCase()
    : resolve(left) === resolve(right);
  if (!host.userDataPath) throw new WorktreeError("用户资料目录不可用，请更新 PAL 后重新启用插件。");
  const manager = new WorktreeManager(host.storagePath, join(host.userDataPath, "worktrees"));
  const composerSettings = new ComposerSettingsStore(host.storagePath);
  const environmentScreen = new Map<string, "main" | "branches">();
  const bindings = host.services?.workspaceBindings;
  if (!bindings) throw new WorktreeError("主体对话工作区服务不可用，请更新 PAL 后重新启用插件。");
  type Snapshot = { current?: { resourceId: string; path: string }; usage: { path: string; sessions: string[]; busy: boolean }[] };
  const resourceCall = (method: string, input: unknown, context: ToolContext) => {
    if (!context.projectId) throw new WorktreeError("请先打开一个项目。");
    return bindings.call(method, input, { projectId: context.projectId, signal: context.signal });
  };
  const snapshot = (paths: string[], context: ToolContext) => resourceCall("snapshot", {
    projectId: context.projectId, paths, ...(context.sessionId ? { sessionId: context.sessionId } : {}),
  }, context) as Promise<Snapshot>;
  const openSessions = new Map<string, string>();
  const jobs = new Map<string, { controller: AbortController; label: string; state: "running" | "done" | "error"; message?: string; start: number; elapsedMs: number }>();
  const key = (context: ToolContext) => context.projectId ?? context.workspacePath ?? "";
  const workspace = (context: ToolContext) => {
    if (!context.workspacePath) throw new WorktreeError("请打开本地 Git 项目后使用工作树。");
    return context.workspacePath;
  };
  const defaults = async (projectId?: string) => Number((await host.config?.read(projectId))?.values.workers ?? 1);
  const execute = async (action: string, raw: unknown, context: ToolContext) => {
    const root = workspace(context);
    const input = (raw ?? {}) as Record<string, unknown>;
    if (action === "list") return manager.list(root, context.signal);
    if (action === "create") {
      const created = await manager.create(root, { ...input, workers: input.workers ?? await defaults(context.projectId) }, context.signal);
      return created;
    }
    if (typeof input.id !== "string") throw new WorktreeError("请选择有效工作树。");
    if (action === "materialize") return manager.materialize(root, input.id, context.signal);
    if (action === "checkout") {
      if (typeof input.ref !== "string" || typeof input.detached !== "boolean") throw new WorktreeError("请填写分支或提交，并选择检出方式。");
      const entry = (await manager.list(root, context.signal)).entries.find(item => item.id === input.id);
      const use = entry && (await snapshot([entry.path], context)).usage[0];
      if (use?.busy) throw new WorktreeError("仍有对话在此工作树运行，请等待任务结束后再切换分支。");
      return manager.checkout(root, input.id, input.ref, input.detached, context.signal);
    }
    if (action === "remove") {
      const entry = (await manager.list(root, context.signal)).entries.find(item => item.id === input.id);
      if (!entry) throw new WorktreeError("工作树不存在，请刷新列表。");
      const target = { projectId: context.projectId, path: entry.path };
      await resourceCall("prepareRemoval", target, context);
      try {
        const result = await manager.remove(root, input.id, context.signal);
        await resourceCall("finishRemoval", target, context);
        return result;
      } catch (error) {
        await resourceCall("cancelRemoval", target, context).catch(() => undefined);
        throw error;
      }
    }
    throw new WorktreeError("未知工作树操作。");
  };
  const run = async (action: string, input: unknown, context: ToolContext) => {
    try { return await execute(action, input, context); }
    catch (error) { console.warn(`Worktree ${action} failed`, error); throw new WorktreeError(friendlyError(error)); }
    finally { if (action !== "list") host.invalidateUi?.(); }
  };
  const start = (action: string, input: unknown, context: ToolContext) => {
    workspace(context);
    if (!host.runBackground) throw new WorktreeError("后台任务接口不可用，请通过工作树工具执行此操作。");
    const id = key(context);
    if (jobs.get(id)?.state === "running") throw new WorktreeError("当前项目已有工作树操作，请等待或取消。");
    const label = ({ create: "创建工作树", materialize: "检出文件", checkout: "切换分支", remove: "移除工作树" })[action] ?? action;
    const job = { controller: new AbortController(), label, state: "running" as "running" | "done" | "error", start: Date.now(), elapsedMs: 0, message: "" };
    jobs.set(id, job);
    try {
      host.runBackground({ ...context, label }, async signal => {
        try {
          const combined = AbortSignal.any([signal, host.signal, job.controller.signal, AbortSignal.timeout(600000)]);
          await run(action, input, { ...context, signal: combined });
          job.state = "done"; job.message = `${label}完成`;
        } catch (error) { job.state = "error"; job.message = friendlyError(error); }
        finally { job.elapsedMs = Date.now() - job.start; host.invalidateUi?.(); }
      });
    } catch (error) { jobs.delete(id); throw error; }
    host.invalidateUi?.();
  };
  host.signal.addEventListener("abort", () => { for (const job of jobs.values()) job.controller.abort(); jobs.clear(); }, { once: true });
  return {
    composer: [{
      id: "pal.worktrees.workspace-preparation", kind: "action", title: "新建工作树",
      configurationUiId: "pal.worktrees.environment",
      requiredPermissions: ["pal.fs.read", "pal.fs.write", "pal.process.spawn", "pal.storage.read", "pal.storage.write"],
      execute: async () => [],
      workspacePreparation: {
        async plan(context) {
          if (!context.projectId || !context.workspacePath) return undefined;
          const settings = await composerSettings.read(context.projectId);
          return settings.enabled ? { title: "正在创建工作树", completedTitle: "已创建工作树" } : undefined;
        },
        async prepare(context, report) {
          if (!context.projectId) throw new WorktreeError("请先打开本地 Git 项目。");
          const settings = await composerSettings.read(context.projectId);
          if (!settings.enabled) throw new WorktreeError("新建工作树已关闭，请重新发送。");
          const created = await manager.create(workspace(context), {
            name: "对话工作树", ref: settings.ref, mode: "full", workers: await defaults(context.projectId),
          }, context.signal, report);
          host.invalidateUi?.();
          return { resourceId: created.id, path: created.path };
        },
      },
    }],
    commands: manifest.declarations.provides.commands.map(definition => ({ ...definition, visibility: "public", run: (input, execution) => run(definition.id.slice("pal.worktrees.".length), input, execution.context) } as PluginCommandContribution)),
    tools: manifest.tools.map(definition => ({
      definition: declaredTool(manifest, definition.id),
      async prepare(input) { return { input, preview: input, executionTimeoutMs: 600000 }; },
      execute: (input, context) => run(definition.id.slice("worktrees_".length), input, context),
    })),
    ui: [{
      id: "pal.worktrees.environment", slot: "pal.composer.environment",
      requiredPermissions: ["pal.fs.read", "pal.process.spawn", "pal.storage.read", "pal.storage.write"],
      actions: ["toggle", "branches", "select-branch", "back"], readOnlyActions: [],
      async render(_request, context) {
        if (!context.projectId) throw new WorktreeError("请先打开一个项目。");
        const settings = await composerSettings.read(context.projectId);
        let branch: string;
        try { branch = settings.ref === "HEAD" ? await manager.currentBranch(workspace(context), context.signal) : settings.ref; }
        catch (error) {
          context.signal.throwIfAborted();
          if (!/not a git repository/i.test(String(error))) throw error;
          return { title: "配置本地环境", badge: "此计算机", children: [{ type: "text" as const, text: "当前目录不是 Git 项目，使用本地目录。", tone: "muted" as const }] };
        }
        const screen = environmentScreen.get(context.projectId) ?? "main";
        const listed = screen === "branches" ? await manager.listBranches(workspace(context), context.signal) : undefined;
        const localBranches = listed?.branches.filter(value => !listed.remoteBranches.includes(value)) ?? [];
        const choices = localBranches.length || listed?.remoteBranches.length
          ? localBranches.map(value => ({ label: value, value, icon: "branch" as const }))
          : [{ label: branch, value: "HEAD", icon: "branch" as const }];
        return {
          title: "配置本地环境",
          badge: settings.enabled ? `新建工作树 · ${branch}` : "此计算机",
          children: screen === "branches" ? [{
            type: "choice-list" as const,
            title: "分支", backAction: "back", searchPlaceholder: "搜索分支...",
            action: "select-branch", selectedValue: choices.some(option => option.value === settings.ref) ? settings.ref : branch,
            groups: [
              { options: listed?.remoteBranches.map(value => ({ label: value, value, icon: "branch" as const })) ?? [] },
              { label: "本地分支", options: choices },
            ],
          }] : [
            { type: "toggle" as const, label: "新建工作树", checked: settings.enabled, action: "toggle", icon: "worktree" as const },
            { type: "configuration-link" as const, label: "分支", value: branch, action: "branches", icon: "branch" as const },
          ],
        };
      },
      async act(action, context) {
        if (!context.projectId) throw new WorktreeError("请先打开一个项目。");
        if (action.id === "toggle") await composerSettings.update(context.projectId, { enabled: action.value === "true" });
        else if (action.id === "branches") environmentScreen.set(context.projectId, "branches");
        else if (action.id === "back") environmentScreen.set(context.projectId, "main");
        else if (action.id === "select-branch") {
          const listed = await manager.listBranches(workspace(context), context.signal);
          if (!action.value || (action.value !== "HEAD" && !listed.branches.includes(action.value)))
            throw new WorktreeError("所选分支已变化，请刷新后重试。");
          await composerSettings.update(context.projectId, { ref: action.value });
          environmentScreen.set(context.projectId, "main");
        }
      },
    }, {
      id: "pal.worktrees.panel", slot: "pal.ui.panel", scope: "project", frontend: "worktrees",
      launcher: { title: "工作树", icon: "box" },
      requiredPermissions: ["pal.fs.read", "pal.fs.write", "pal.process.spawn", "pal.storage.read", "pal.storage.write", "pal.app-workspaces.read", "pal.app-workspaces.write"],
      actions: ["create", "materialize", "checkout", "remove", "refresh", "copy", "cancel", "bind", "unbind", "new-conversation"], readOnlyActions: ["refresh"],
      actionLimits: { maxValueChars: 20000, timeoutMs: 60000 },
      async render(_request, context) {
        let data: PanelData;
        try {
          const result = await manager.list(workspace(context), context.signal);
          const state = await snapshot(result.entries.map(item => item.path), context);
          const currentResourceId = result.entries.find(item => state.current && samePath(item.path, state.current.path))?.id;
          const openSessionId = openSessions.get(key(context));
          data = {
            entries: result.entries.map(({ path, ...entry }) => {
              const use = state.usage.find(item => samePath(item.path, path));
              return { ...entry, resourceId: entry.id, current: entry.id === currentResourceId, usedCount: use?.sessions.length ?? 0, busy: use?.busy ?? false };
            }),
            branches: result.branches, workers: await defaults(context.projectId), hasSession: Boolean(context.sessionId),
            ...(currentResourceId ? { currentResourceId } : {}),
            ...(openSessionId ? { openSessionId } : {}),
          };
          if (openSessionId) openSessions.delete(key(context));
        } catch (error) { data = { entries: [], branches: [], workers: 1, hasSession: Boolean(context.sessionId), error: friendlyError(error) }; }
        const job = jobs.get(key(context));
        if (job) data.job = { label: job.label, state: job.state, elapsedMs: job.state === "running" ? Date.now() - job.start : job.elapsedMs, ...(job.message ? { message: job.message } : {}) };
        return { title: "工作树", data, children: [], width: "wide", scroll: true };
      },
      async act(action, context) {
        try {
          if (action.id === "refresh") return;
          if (action.id === "cancel") { jobs.get(key(context))?.controller.abort(); return; }
          const input = JSON.parse(action.value ?? "{}");
          if (action.id === "copy") {
            const entry = (await manager.list(workspace(context), context.signal)).entries.find(item => item.id === input.id);
            if (!entry || !host.command) throw new WorktreeError("路径复制不可用，请刷新并检查剪贴板授权。");
            await host.command(context).execute("pal.clipboard.write", { text: entry.path });
            await host.public?.(context).toast.show({ text: "工作树路径已复制", level: "success" });
          } else if (action.id === "bind" || action.id === "new-conversation") {
            const entry = (await manager.list(workspace(context), context.signal)).entries.find(item => item.id === input.id);
            if (!entry || entry.primary || !["ready", "external"].includes(entry.state)) throw new WorktreeError("请先完成此工作树的检出。");
            const resource = { resourceId: entry.id, path: entry.path };
            if (action.id === "bind") {
              if (!context.sessionId) throw new WorktreeError("请先打开一个对话，再选择工作树。");
              await resourceCall("bind", { projectId: context.projectId, sessionId: context.sessionId, resource }, context);
              await host.public?.(context).toast.show({ text: "当前对话已切换到此工作树", level: "success" }).catch(() => undefined);
            } else {
              const created = await resourceCall("createConversation", { projectId: context.projectId, resource }, context) as { sessionId: string };
              openSessions.set(key(context), created.sessionId);
            }
            host.invalidateUi?.();
          } else if (action.id === "unbind") {
            if (!context.sessionId) throw new WorktreeError("请先打开一个对话。");
            await resourceCall("bind", { projectId: context.projectId, sessionId: context.sessionId, resource: null }, context);
            await host.public?.(context).toast.show({ text: "当前对话已切回项目工作区", level: "success" }).catch(() => undefined);
            host.invalidateUi?.();
          } else if (action.id === "remove") {
            const ui = host.public?.(context);
            if (!ui) throw new WorktreeError("确认窗口不可用，请使用工作树移除工具。");
            if (await ui.dialog.confirm({ title: "移除工作树", content: "将移除此工作目录，Git 分支和提交会保留。有本地文件时会停止操作。", confirmText: "移除", tone: "danger" })) start(action.id, input, context);
          } else start(action.id, input, context);
        } catch (error) {
          const text = error instanceof SyntaxError ? "输入格式不正确，请重新填写。" : friendlyError(error);
          await host.public?.(context).toast.show({ text, level: "error" }).catch(() => undefined);
          throw new WorktreeError(text);
        }
      },
    }],
  };
};
