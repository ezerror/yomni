import { quickPanels } from "./quick-panels";
import type { PluginContext } from "@yomni/contracts/plugin";
import type { AgentPluginCapabilities } from "@yomni/plugin-sdk/agent";

import { basename, join } from "node:path";
import { randomUUID } from "node:crypto";
import type { PluginModule } from "@yomni/plugin-sdk";
import type { ToolContext } from "@yomni/plugin-sdk/agent";
import {
  ActionError,
  commit,
  emptyGit,
  gitRunner,
  processOutput,
  readGit,
  switchBranch,
  syncGit,
  type GitState,
} from "./git";
import { ScriptStore, type ProjectScript } from "./scripts";
import { WorktreeSetup } from "./worktree-setup";
import { comparisonPanel, modelComparison } from "./model-comparison";
import { groupCommand, groupPanel, worktreeGroups } from "./worktree-group";
import type { DesktopPluginCapabilities } from "@yomni/plugin-sdk/desktop";
import manifest from "../yomni-manifest.json";
import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import type { TaskHandle } from "@yomni/contracts";
import { ConversationFoldersClient, WorkspaceResourceClient, type ConversationFolder } from "@yomni/plugin-sdk/workspace-resources";

type DomainPluginContext = PluginContext & AgentPluginCapabilities & Pick<DesktopPluginCapabilities, "panels" | "desktopWindows">;

export interface ProjectState {
  workspace: string;
  repositoryId?: string;
  repositories?: {id:string;name:string;kind:"git"|"plain"|"missing"}[];
  folders?: readonly ConversationFolder[];
  git: GitState;
  scripts: ProjectScript[];
  preferredScript?: string;
  worktreeSetup?: string[];
  job?: {
    id: string;
    action: string;
    label: string;
    state: "running" | "done" | "error";
  };
  error?: string;
}
const labels: Record<string, string> = {
  refresh: "读取项目状态",
  "select-repository": "Select repository",
  "attach-folder": "Attach folder",
  "detach-folder": "Detach folder",
  init: "初始化 Git",
  reveal: "打开目录",
  switch: "切换分支",
  "create-branch": "创建分支",
  commit: "提交改动",
  push: "推送分支",
  pull: "拉取改动",
  "save-script": "保存脚本",
  "delete-script": "删除脚本",
  "run-script": "运行脚本",
  "set-worktree-setup": "Configure worktree setup",
};

const activateContributions: PluginModule<DomainPluginContext>["activate"] =
  async (host) => {
    const comparison = modelComparison(host);
    const groups = worktreeGroups(host);
    const store = new ScriptStore(join(host.storagePath, "scripts"));
    const setup = new WorktreeSetup(host.storagePath);
    const states = new Map<string, ProjectState>();
    const running = new Map<
      string,
      { context: ToolContext; controller: AbortController; task: TaskHandle }
    >();
    const get = (context: ToolContext) => {
      const key = JSON.stringify([
        context.projectId,
        context.sessionId,
        context.workspacePath,
      ]);
      let state = states.get(key);
      if (!state) {
        state = {
          workspace: basename(context.workspacePath ?? "") || "工作目录",
          git: emptyGit(),
          scripts: [],
        };
        states.set(key, state);
      }
      return state;
    };
    host.signal.addEventListener("abort", () => states.clear(), { once: true });
    return {
      commands: manifest.declarations.provides.commands.map(definition => ({
        ...definition, visibility: "private" as const,
        run: async (input, execution) => {
          if (definition.id === groupCommand) return { sessionId: await groups.launch(input as Parameters<typeof groups.launch>[0], execution.context) };
          if (definition.id === "yomni.project-actions.open-comparison-result") return comparison.open(input, execution.context);
          await comparison.launch(input as Parameters<typeof comparison.launch>[0], execution.context);
          return {started:true};
        },
      })),
      runHooks: [{
        id: "initialize-worktree",
        beforePrompt: (request) => setup.prepare(host, request),
      }],
      async sessionDeleted(event) {
        const tasks = [...running.values()].filter(
          (entry) =>
            entry.context.sessionId === event.sessionId &&
            entry.context.projectId === event.projectId,
        );
        for (const entry of tasks) entry.controller.abort();
        await Promise.allSettled(tasks.map((entry) => entry.task.result()));
        for (const key of states.keys()) {
          const [projectId, sessionId] = JSON.parse(key);
          if (
            (projectId ?? undefined) === event.projectId &&
            sessionId === event.sessionId
          )
            states.delete(key);
        }
      },
      slots: manifest.declarations.provides.slots,
      renderers: [
        {
          id: "yomni.project-actions.header",
          workModes: ["coding"],
          hostRenderer: "entry",
          requiredPermissions: [
            "yomni.fs.read",
            "yomni.fs.write",
            "yomni.process.spawn",
            "yomni.storage.read",
            "yomni.storage.write",
          ],
          actions: [...Object.keys(labels), "compare-models", "group-worktrees"],
          actionLimits: { maxValueChars: 20000 },
          async render(_request, context) {
            return {
              title: "项目操作",
              children: [],
              hidden: !context.workspacePath,
              data: get(context),
            };
          },
          async act(action, context, request) {
            if (action.id === "compare-models" || action.id === "group-worktrees") {
              if (!host.panels) throw new ActionError("Reopen the project conversation and try again.");
              await host.panels.open(action.id === "compare-models" ? comparisonPanel : groupPanel, undefined, context);
              return;
            }
            if (
              !labels[action.id] ||
              !context.workspacePath ||
              !host.command ||
              !host.tasks
            )
              throw new ActionError("请打开有工作目录的会话后重试。");
            const state = get(context);
            if (state.job?.state === "running") {
              if (action.id === "refresh") return;
              throw new ActionError("操作正在执行，请稍候。");
            }
            let pickedFolder: string | undefined;
            if (action.id === "attach-folder") {
              if (!host.public || !host.services?.conversationFolders || !host.services.comparisonResources)
                throw new ActionError(request.locale.startsWith("zh") ? "请启用工作区资源插件后重试。" : "Enable workspace resources and try again.");
              pickedFolder = (await host.public(context).picker.directory({})) ?? undefined;
              if (!pickedFolder) return;
              if (get(context).job?.state === "running") throw new ActionError(request.locale.startsWith("zh") ? "当前操作结束后请重试。" : "Try again after the current operation finishes.");
            }
            const localizedLabels:Record<string,string>={"attach-folder":"关联目录","detach-folder":"移除目录关联","select-repository":"选择仓库"};
            const job: NonNullable<ProjectState["job"]> = {
              id: randomUUID(),
              action: action.id,
              label: request.locale.startsWith("zh") ? localizedLabels[action.id] ?? labels[action.id]! : labels[action.id]!,
              state: "running",
            };
            state.job = job;
            state.error = undefined;
            try {
              const controller = new AbortController();
              const task = host.tasks.start({
                context,
                title: job.label,
                signal: controller.signal,
                run: async ({ signal }) => {
                  const current = { ...context, signal },
                    root = context.workspacePath!;
                  const client = host.command!(current);
                  const folderHandle = host.services?.conversationFolders;
                  const folders = folderHandle && new ConversationFoldersClient(folderHandle);
                  const resourceHandle = host.services?.comparisonResources;
                  const isGitMutation = ["switch","create-branch","commit","push","pull"].includes(action.id);
                  let value = action.value;
                  const resolve = async (id: string) => {
                    if (id === ".") return root;
                    const item = await client.execute("yomni.git.project.repositories",{repositoryId:id}) as {path:string};
                    return item.path;
                  };
                  const project = context.projectId ?? root;
                  let failed = false;
                  try {
                    let selected = state.repositoryId ?? ".";
                    if (isGitMutation && value?.startsWith("{")) {
                      const payload = JSON.parse(value);
                      if (typeof payload.repositoryId === "string") {
                        selected = payload.repositoryId;
                        value = payload.value;
                      }
                    }
                    const git = gitRunner(client, isGitMutation ? await resolve(selected) : root, signal);
                    if (isGitMutation && selected === "." && (await git(["rev-parse","--show-prefix"])).trim())
                      throw new ActionError(request.locale.startsWith("zh") ? "请先选择仓库根目录。" : "Select a repository root first.");
                    if (action.id === "select-repository") {
                      if (!value || !state.repositories?.some(item=>item.id===value && item.kind === "git")) throw new ActionError(request.locale.startsWith("zh") ? "请刷新后重新选择仓库。" : "Refresh and select a repository again.");
                      await resolve(value);
                      state.repositoryId=value;
                    }
                    else if (action.id === "attach-folder") {
                      if (!folders || !resourceHandle || !pickedFolder) throw new Error("Workspace resources unavailable");
                      const resource = await new WorkspaceResourceClient(resourceHandle).register({path:pickedFolder},current);
                      await folders.add(resource.id,current);
                    }
                    else if (action.id === "detach-folder") {
                      if (!folders || !value) throw new Error("Choose a linked folder");
                      await folders.remove(value,current);
                    }
                    else if (action.id === "init") await git(["init"]);
                    else if (action.id === "reveal")
                      await processOutput(
                        client,
                        root,
                        process.platform === "win32"
                          ? "explorer.exe"
                          : process.platform === "darwin"
                            ? "open"
                            : "xdg-open",
                        [root],
                        signal,
                        process.platform === "win32" ? [0, 1] : [0],
                      );
                    else if (action.id === "switch")
                      await switchBranch(git, value ?? "");
                    else if (action.id === "create-branch") {
                      const branch = value?.trim();
                      if (
                        !branch ||
                        branch.startsWith("-") ||
                        branch.length > 200
                      )
                        throw new ActionError("请输入有效分支名。");
                      if ((await readGit(git)).files)
                        throw new ActionError(
                          "请先提交或贮藏工作区改动，再创建分支。",
                        );
                      await git(["check-ref-format", "--branch", branch]);
                      await git(["switch", "-c", branch]);
                    } else if (action.id === "commit") {
                      const input = JSON.parse(value ?? "{}");
                      if (
                        typeof input.message !== "string" ||
                        input.message.length > 1200 ||
                        typeof input.includeAll !== "boolean" ||
                        typeof input.push !== "boolean"
                      )
                        throw new ActionError("请重新填写提交表单。");
                      await commit(
                        git,
                        input.message,
                        input.includeAll,
                        input.push,
                      );
                    } else if (action.id === "push" || action.id === "pull") {
                      await syncGit(git, action.id);
                    } else if (action.id === "save-script")
                      await store.update(
                        project,
                        JSON.parse(action.value ?? "{}"),
                      );
                    else if (action.id === "delete-script")
                      await store.update(project, {
                        id: action.value,
                        remove: true,
                      });
                    else if (action.id === "set-worktree-setup") {
                      const selection = JSON.parse(action.value ?? "{}");
                      const script = (await store.list(project, root, request.locale)).find((item) => item.id === selection.id);
                      if (!script?.runOnWorktreeCreate || typeof selection.enabled !== "boolean")
                        throw new ActionError(request.locale.startsWith("zh") ? "请刷新并重新选择初始化脚本。" : "Refresh and select the setup script again.");
                      await setup.select(project, script, selection.enabled, request.locale);
                    } else if (action.id === "run-script") {
                      const script = (await store.list(project, root, request.locale)).find(
                        (item) => item.id === action.value,
                      );
                      if (!script)
                        throw new ActionError("脚本已不存在，请刷新后重试。");
                      const terminal = (await client.execute(
                        "yomni.terminal.open",
                        { cwd: root },
                      )) as { tabId: string };
                      await client.execute("yomni.terminal.send", {
                        tabId: terminal.tabId,
                        input: script.command,
                      });
                      state.preferredScript = script.id;
                      if (script.previewUrl) {
                        try {
                          await client.execute("yomni.browser.open", { url: script.previewUrl });
                        } catch {
                          throw new ActionError(request.locale.startsWith("zh")
                            ? "脚本已启动。请启用浏览器插件，或在浏览器中打开预览地址。"
                            : "The script started. Enable the browser plugin or open the preview URL in a browser.");
                        }
                      }
                    }
                  } catch (error) {
                    failed = true;
                    console.warn(`Project actions: ${action.id}`, error);
                    state.error =
                      error instanceof ActionError
                        ? error.message
                        : action.id.endsWith("-folder")
                          ? (request.locale.startsWith("zh") ? "请检查目录是否存在及关联目录权限，然后重试。" : "Check the directory and related-folder permissions, then try again.")
                        : action.id === "run-script"
                          ? "无法运行脚本，请启用终端插件并检查权限。"
                          : "操作未完成，请在终端检查 Git 状态、身份、远程权限或提交钩子后重试。";
                  }
                  try {
                    signal.throwIfAborted();
                    state.scripts = await store.list(project, root, request.locale);
                    state.worktreeSetup = [...await setup.enabled(project)];
                    state.folders = await folders?.list(current).catch(() => undefined);
                    const catalog = await client.execute("yomni.git.project.repositories",{}).catch(()=>undefined) as {items:NonNullable<ProjectState["repositories"]>} | undefined;
                    state.repositories = catalog?.items;
                    const available = state.repositories?.filter(item=>item.kind === "git") ?? [];
                    if (!available.some(item=>item.id===state.repositoryId)) state.repositoryId = available[0]?.id;
                    state.git = await readGit(gitRunner(client,await resolve(state.repositoryId ?? "."),signal));
                  } catch (error) {
                    console.warn("Project actions: refresh", error);
                    failed = true;
                    state.error ??= error instanceof ActionError
                      ? error.message
                      : "无法刷新状态，请检查 Git 安装、工作目录和插件权限后重试。";
                  } finally {
                    job.state = failed ? "error" : "done";
                    host.invalidateUi?.(current.sessionId);
                  }
                  if (action.id !== "refresh" && (action.id !== "select-repository" || failed) && !signal.aborted) {
                    try {
                      await host.public?.(current).toast.show({
                        text: state.error ?? (request.locale.startsWith("zh") ? `${job.label}完成` : `${job.label} complete`),
                        level: failed ? "error" : "success",
                      });
                    } catch (error) {
                      console.warn("Project actions: notification", error);
                    }
                  }
                },
              });
              running.set(job.id, { context, controller, task });
              void task
                .result()
                .catch(() => {})
                .finally(() => running.delete(job.id));
            } catch (error) {
              state.job = undefined;
              throw error;
            }
          },
        },
        comparison.renderer, groups.renderer,
        ...quickPanels(host),
      ],
    };
  };

export const activate: typeof activateContributions = async (host) =>
  agentSupportContributions(host, (await activateContributions(host)) ?? {});
