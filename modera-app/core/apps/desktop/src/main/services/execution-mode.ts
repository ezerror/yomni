import type { AgentToolExecutor, StartRunInput, ToolCall, ToolContext, ToolDefinition } from "@modera/contracts";

const PLAN_READ_TOOLS = new Set(["workspace_read", "glob_files", "grep_search", "research_project", "web_search", "web_fetch", "attachment_read", "skill_resource_read", "tool_result_read", "terminal_read", "terminal_list", "ask_user_question"]);

export function executionModeInstructions(mode: StartRunInput["executionMode"]): string | undefined {
  if (mode === "plan") return [
    "Plan mode is active. Inspect available evidence using read-only tools and non-mutating inspection commands. Do not change files, run mutating commands, or claim that implementation is complete.",
    "Resolve discoverable facts by inspecting the workspace. Do not claim a tool or project is unavailable without checking what is actually available. If inspection is unavailable, state that limit briefly and continue planning from the user's request.",
    "Choose pragmatic defaults for routine implementation details such as framework, storage, and file layout. A broad request such as creating a todo app is sufficient to produce a plan; list the chosen defaults as assumptions. Ask the user only when a missing decision materially changes the product outcome or cannot be safely assumed.",
    "For a material decision, use ask_user_question when it is available. Give a focused question with 2-4 meaningful, mutually exclusive options and put the recommended option first. Wait for the user's answer, then use it to finish the plan. Do not present the question as a final plain-text reply when the interaction tool is available. If the tool is unavailable, ask the question in the final reply and wait for a follow-up.",
    "When the plan is decision complete, write the final answer as one Markdown plan enclosed in <proposed_plan> and </proposed_plan> tags. Include a title, summary, implementation changes, verification, and assumptions. Do not ask the user to implement it in the final answer; the host presents a separate confirmation action. If a material decision is still missing, ask the question instead of presenting an incomplete plan.",
  ].join(" ");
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
