import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import { toolProviderContributions } from "@yomni/plugin-sdk/tool-provider";
import { join } from "node:path";
import { definePlugin, type PluginModule } from "@yomni/plugin-sdk";
import {
  type ToolContext,
  type PromptHookRequest,
  type SessionCreatedHookEvent,
  type RunFinishedHookEvent,
  type ToolHookRequest,
  type ToolHookResult,
} from "@yomni/plugin-sdk/agent";
import { HookStore, type HookEvent } from "./store";
import { HookHistory, type HookRecord } from "./history";
import { runHookCommand } from "./runner";
import manifest from "../yomni-manifest.json";

function matches(pattern: string | undefined, name: string): boolean {
  if (!pattern) return true;
  const escaped = pattern
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^${escaped.join(".*")}$`).test(name);
}

const activateContributions: PluginModule["activate"] = async (host) => {
  const store = new HookStore(join(host.storagePath, "hooks.json"));
  const history = new HookHistory(join(host.storagePath, "hook-history.json"));
  const invoke = async (
    event: HookEvent,
    context: ToolContext,
    payload: Record<string, unknown>,
    toolName?: string,
  ): Promise<string | undefined> => {
    if (!context.projectId) return undefined;
    const rules = await store.effective(context.projectId);
    for (const rule of rules) {
      if (rule.event !== event || !matches(rule.toolPattern, toolName ?? ""))
        continue;
      const start = performance.now();
      const base = {
        at: new Date().toISOString(),
        event,
        name: rule.name,
        projectId: context.projectId,
      };
      const record = async (
        outcome: HookRecord["outcome"],
        exitCode: number | null,
      ) => {
        await history
          .append({
            ...base,
            outcome,
            exitCode,
            durationMs: Math.round(performance.now() - start),
          })
          .catch((error) =>
            console.warn("[yomni.hooks] history unavailable", error),
          );
      };
      try {
        const outcome = await runHookCommand(host, rule, context, {
          version: 1,
          event,
          ruleId: rule.id,
          projectId: context.projectId,
          sessionId: context.sessionId,
          runId: context.runId,
          workspacePath: context.workspacePath,
          ...payload,
        });
        if (outcome.timedOut || outcome.code === null || outcome.code >= 2) {
          const before = event === "beforePrompt" || event === "beforeTool";
          const reason = (outcome.stderr || outcome.stdout)
            .trim()
            .slice(0, 1000);
          const message = `钩子「${rule.name}」${outcome.timedOut ? "执行超时" : before ? "阻止了操作" : "报告了错误"}${reason ? `：${reason}` : ""}`;
          await record(before ? "blocked" : "failed", outcome.code);
          if (before) return message;
          console.warn(`[yomni.hooks] ${event}: ${message}`);
        } else if (outcome.code === 1) {
          const message = (outcome.stderr || outcome.stdout)
            .trim()
            .slice(0, 300);
          await record("warned", 1);
          console.warn(`[yomni.hooks] ${event}: ${rule.name}: ${message}`);
        } else {
          await record("passed", outcome.code);
        }
      } catch (error) {
        await record("failed", null);
        throw error;
      }
    }
    return undefined;
  };
  const observe = async (
    event: HookEvent,
    context: ToolContext,
    payload: Record<string, unknown>,
    toolName?: string,
  ) => {
    try {
      await invoke(event, context, payload, toolName);
    } catch (error) {
      console.warn(`[yomni.hooks] ${event} failed`, error);
    }
  };
  const registered = await definePlugin((yomni) => {
    for (const declaration of manifest.declarations.provides.commands)
      yomni.command.register({
        ...declaration,
        visibility: "private",
        run: async (input, execution) => {
          const value = input as Record<string, unknown>;
          if (value.scope !== "global" && value.scope !== "project")
            throw new Error("钩子范围无效");
          const projectId =
            value.scope === "project" ? execution.context.projectId : undefined;
          if (value.scope === "project" && !projectId)
            throw new Error("请先选择项目");
          if (declaration.id.endsWith(".save")) {
            if (!Number.isSafeInteger(value.revision))
              throw new Error("钩子版本无效");
            await store.save(
              value.revision as number,
              value.rules,
              execution.context.signal,
              projectId,
            );
          }
          const [state, records] = await Promise.all([
            store.read(projectId),
            history.read(projectId),
          ]);
          return {
            ...state,
            records,
            projectId: execution.context.projectId ?? null,
          };
        },
      });
  }).activate(host);
  return {
    ...registered,
    runHooks: [
      {
        id: "commands",
        beforePrompt: (request: PromptHookRequest) =>
          invoke("beforePrompt", request, {
            content: request.content,
            queued: request.queued,
          }),
        sessionCreated: (event: SessionCreatedHookEvent) =>
          observe("sessionCreated", event, {}),
        runFinished: (event: RunFinishedHookEvent) =>
          observe("runFinished", event, {
            status: event.status,
            content: event.content,
            error: event.error,
          }),
      },
    ],
    toolHooks: [
      {
        id: "commands",
        guard: (request: ToolHookRequest) =>
          invoke(
            "beforeTool",
            request.context,
            {
              toolName: request.call.name,
              toolCallId: request.call.id,
              input: request.call.input,
            },
            request.call.name,
          ),
        result: (event: ToolHookResult) =>
          observe(
            "afterTool",
            event.context,
            {
              toolName: event.call.name,
              toolCallId: event.call.id,
              input: event.call.input,
              content: event.content,
            },
            event.call.name,
          ),
      },
    ],
    settings: {
      commands: manifest.declarations.provides.commands.map((item) => item.id),
    },
  };
};

export const activate: typeof activateContributions = async (host) =>
  toolProviderContributions(
    host,
    agentSupportContributions(host, (await activateContributions(host)) ?? {}),
  );
