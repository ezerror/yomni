import type { PluginUiRenderer, ToolContext } from "@yomni/contracts";
import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import type { ComposerSettingsStore } from "./composer-settings";
import { WorktreeError, type WorktreeManager } from "./worktrees";

export function worktreeEnvironment(
  manager: WorktreeManager,
  composerSettings: ComposerSettingsStore,
): PluginUiRenderer {
  const screens = new Map<string, "main" | "branches">();
  const repository = (context: ToolContext) =>
    context.workspacePath
      ? manager.isRepository(context.workspacePath, context.signal)
      : Promise.resolve(false);
  return {
    id: "yomni.worktrees.environment",
    requiredPermissions: [
      "yomni.fs.read",
      "yomni.process.spawn",
      "yomni.storage.read",
      "yomni.storage.write",
    ],
    actions: ["toggle", "branches", "select-branch", "back"],
    readOnlyActions: [],
    async render(request, context) {
      const zh = request.locale.startsWith("zh");
      const title = zh ? "执行环境" : "Execution environment";
      if (isRemotePath(context.workspacePath))
        return {
          title,
          children: [
            {
              type: "text",
              tone: "muted",
              text: zh
                ? "此处暂不支持为 SSH 项目新建工作树"
                : "Creating a worktree here is unavailable for SSH projects.",
            },
          ],
        };
      const settings = context.projectId
        ? await composerSettings.read(context.projectId)
        : { enabled: false, ref: "HEAD" };
      const available = !!context.projectId && (await repository(context));
      const toggle = {
        type: "toggle" as const,
        label: "新建工作树",
        checked: available && settings.enabled,
        disabled: !available,
        action: "toggle",
        icon: "worktree" as const,
      };
      if (!available || !context.projectId)
        return { title, badge: "此计算机", children: [toggle] };
      const screen = screens.get(context.projectId) ?? "main";
      const branch =
        settings.ref === "HEAD" && (settings.enabled || screen === "branches")
          ? await manager.currentBranch(context.workspacePath!, context.signal)
          : settings.ref;
      const listed =
        screen === "branches"
          ? await manager.listBranches(context.workspacePath!, context.signal)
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
        title,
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
                toggle,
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
    async act(action, context, request) {
      if (isRemotePath(context.workspacePath))
        throw new WorktreeError(
          request.locale.startsWith("zh")
            ? "请在本地 Git 项目中使用此工作树操作。"
            : "Open a local Git project to use this worktree action.",
        );
      if (!context.projectId) throw new WorktreeError("请先打开一个项目。");
      if (
        (action.id === "branches" ||
          action.id === "select-branch" ||
          (action.id === "toggle" && action.value === "true")) &&
        !(await repository(context))
      )
        throw new WorktreeError("请打开本地 Git 项目后使用工作树。");
      if (action.id === "toggle")
        await composerSettings.update(context.projectId, {
          enabled: action.value === "true",
        });
      else if (action.id === "branches")
        screens.set(context.projectId, "branches");
      else if (action.id === "back") screens.set(context.projectId, "main");
      else if (action.id === "select-branch") {
        const listed = await manager.listBranches(
          context.workspacePath!,
          context.signal,
        );
        if (
          !action.value ||
          (action.value !== "HEAD" && !listed.branches.includes(action.value))
        )
          throw new WorktreeError("所选分支已变化，请刷新后重试。");
        await composerSettings.update(context.projectId, { ref: action.value });
        screens.set(context.projectId, "main");
      }
    },
  };
}
