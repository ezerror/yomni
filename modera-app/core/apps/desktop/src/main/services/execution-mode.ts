import type { AgentToolExecutor, StartRunInput, ToolCall, ToolContext, ToolDefinition } from "@modera/contracts";

const PLAN_READ_TOOLS = new Set(["web_search", "web_fetch", "attachment_read", "skill_resource_read", "tool_result_read", "terminal_read", "terminal_list"]);

export function executionModeInstructions(mode: StartRunInput["executionMode"]): string | undefined {
  if (mode === "plan") return "Plan mode is active. Inspect available evidence and propose a concrete implementation plan. Do not make changes, execute commands, or claim that implementation is complete. Ask only for decisions that materially affect the plan.";
  if (mode === "goal") return "Goal mode is active. Pursue the user's outcome through implementation and verification. Keep track of what remains, check the result against concrete evidence, and report completion only when the outcome is verified. If the outcome is verified, end the final answer with the exact token [[MODERA_GOAL_COMPLETE]]. Otherwise explain remaining work or the blocker. Do not emit the completion token for a partial result.";
  return undefined;
}

/** Read-only tool boundary for the in-process planning agent. */
export function planningExecutor(executor: AgentToolExecutor): AgentToolExecutor {
  const allowed = (name: string) => PLAN_READ_TOOLS.has(name);
  return {
    definitions: (context?: ToolContext): readonly ToolDefinition[] => executor.definitions(context).filter(tool => allowed(tool.id)),
    guidance: (context) => executor.guidance(context),
    title: (name) => executor.title(name),
    completedCall: (sessionId, callId) => executor.completedCall(sessionId, callId),
    execute: (call: ToolCall, context: ToolContext, maxResultBytes?: number) => {
      if (!allowed(call.name)) throw new Error(`Tool ${call.name} is unavailable in plan mode`);
      return executor.execute(call, context, maxResultBytes);
    },
  };
}
