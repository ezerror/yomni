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
  type GitState,
} from "./git";
import { ScriptStore, type ProjectScript } from "./scripts";
import manifest from "../yomni-manifest.json";
import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import type { TaskHandle } from "@yomni/contracts";

type DomainPluginContext = PluginContext & AgentPluginCapabilities;

export interface ProjectState {
  workspace: string;
  git: GitState;
  scripts: ProjectScript[];
  preferredScript?: string;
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
};

const activateContributions: PluginModule<DomainPluginContext>["activate"] =
  async (host) => {
    const store = new ScriptStore(join(host.storagePath, "scripts"));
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
      ui: [
        {
          id: "yomni.project-actions.header",
          slot: "yomni.conversation.header",
          hostRenderer: "entry",
          requiredPermissions: [
            "yomni.fs.read",
            "yomni.fs.write",
            "yomni.process.spawn",
            "yomni.storage.read",
            "yomni.storage.write",
          ],
          actions: Object.keys(labels),
          actionLimits: { maxValueChars: 20000 },
          async render(_request, context) {
            return {
              title: "项目操作",
              children: [],
              hidden: !context.workspacePath,
              data: get(context),
            };
          },
          async act(action, context) {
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
            const job: NonNullable<ProjectState["job"]> = {
              id: randomUUID(),
              action: action.id,
              label: labels[action.id]!,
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
                  const client = host.command!(current),
                    git = gitRunner(client, root, signal);
                  const project = context.projectId ?? root;
                  let failed = false;
                  try {
                    if (action.id === "init") await git(["init"]);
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
                      await switchBranch(git, action.value ?? "");
                    else if (action.id === "create-branch") {
                      const branch = action.value?.trim();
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
                      const input = JSON.parse(action.value ?? "{}");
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
                      if (!(await readGit(git)).upstream)
                        throw new ActionError(
                          "请先在终端为当前分支设置远程上游。",
                        );
                      await git(
                        action.id === "pull" ? ["pull", "--ff-only"] : ["push"],
                      );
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
                    else if (action.id === "run-script") {
                      const script = (await store.read(project)).find(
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
                    }
                  } catch (error) {
                    failed = true;
                    console.warn(`Project actions: ${action.id}`, error);
                    state.error =
                      error instanceof ActionError
                        ? error.message
                        : action.id === "run-script"
                          ? "无法运行脚本，请启用终端插件并检查权限。"
                          : "操作未完成，请在终端检查 Git 状态、身份、远程权限或提交钩子后重试。";
                  }
                  try {
                    signal.throwIfAborted();
                    state.scripts = await store.read(project);
                    state.git = await readGit(git);
                  } catch (error) {
                    console.warn("Project actions: refresh", error);
                    failed = true;
                    state.error ??=
                      "无法刷新状态，请检查 Git 安装、工作目录和插件权限后重试。";
                  } finally {
                    job.state = failed ? "error" : "done";
                    host.invalidateUi?.(current.sessionId);
                  }
                  if (action.id !== "refresh" && !signal.aborted) {
                    try {
                      await host.public?.(current).toast.show({
                        text: state.error ?? `${job.label}完成`,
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
      ],
    };
  };

export const activate: typeof activateContributions = async (host) =>
  agentSupportContributions(host, (await activateContributions(host)) ?? {});
