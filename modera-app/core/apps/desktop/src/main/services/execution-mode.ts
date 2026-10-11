import type {
  AgentToolExecutor,
  ChatMessage,
  StartRunInput,
  ToolCall,
  ToolContext,
  ToolDefinition,
} from "@modera/contracts";

const PLAN_READ_TOOLS = new Set([
  "filesystem_read",
  "glob_files",
  "grep_search",
  "research_project",
  "web_search",
  "web_fetch",
  "attachment_read",
  "skill_resource_read",
  "tool_result_read",
  "terminal_read",
  "terminal_list",
  "ask_user_question",
  "approve_plan",
]);

/** Some models omit the internal marker while explicitly reporting verified completion. */
export function goalCompletionSignal(content: string): boolean {
  const text = content.trim();
  if (text.endsWith("[[MODERA_GOAL_COMPLETE]]")) return true;
  const opening = text
    .replace(/^#{1,6}\s*/, "")
    .replace(/^\*\*/, "")
    .slice(0, 160);
  const complete =
    /^(?:已复核[，,：:\s]*)?(?:目标(?:已经|已)?(?:完成|达成)|任务(?:已经|已)?完成)(?=[，,。.:：!！\s]|$)/.test(
      opening,
    ) ||
    /^(?:verified[,:\s]+)?(?:the )?(?:goal|task) (?:is )?(?:complete|completed|achieved)(?=[,.:!\s]|$)/i.test(
      opening,
    );
  return (
    complete &&
    !/未完成|尚未完成|无法完成|未达成|not complete|incomplete|not achieved/i.test(
      opening,
    )
  );
}

export function executionModeInstructions(
  mode: StartRunInput["executionMode"],
): string | undefined {
  if (mode === "plan")
    return [
      "Plan mode is active. Inspect available evidence using read-only tools and non-mutating inspection commands. Do not change files, run mutating commands, or claim that implementation is complete.",
      "Resolve discoverable facts by inspecting the workspace. Do not claim a tool or project is unavailable without checking what is actually available. If inspection is unavailable, state that limit briefly and continue planning from the user's request.",
      "Choose pragmatic defaults for routine implementation details such as framework, storage, and file layout. A broad request such as creating a todo app is sufficient to produce a plan; list the chosen defaults as assumptions. Ask the user only when a missing decision materially changes the product outcome or cannot be safely assumed.",
      "For a material decision, use ask_user_question when it is available. Give a focused question with 2-4 meaningful, mutually exclusive options and put the recommended option first. Wait for the user's answer, then use it to finish the plan. Do not present the question as a final plain-text reply when the interaction tool is available. If the tool is unavailable, ask the question in the final reply and wait for a follow-up.",
      "When the plan is decision complete, call approve_plan with the full Markdown plan. Include a title, summary, implementation changes, verification, and assumptions. The tool waits for the user's explicit choice; do not implement before it returns approved: true. If the user chooses to keep planning, revise the plan and call approve_plan again. Do not ask for approval in a final plain-text reply.",
    ].join(" ");
  if (mode === "goal")
    return "Goal mode is active. Pursue the user's outcome through implementation and verification. Keep track of what remains, check the result against concrete evidence, and report completion only when the outcome is verified. If the outcome is verified, end the final answer with the exact token [[MODERA_GOAL_COMPLETE]]. Otherwise explain remaining work or the blocker. Do not emit the completion token for a partial result.";
  return undefined;
}

/** Read-only tool boundary for the in-process planning agent. */
export function approvedPlanInHistory(
  messages: readonly ChatMessage[],
): boolean {
  const start = messages.map((message) => message.role).lastIndexOf("user");
  const calls = new Set(
    messages
      .slice(start + 1)
      .flatMap(
        (message) =>
          message.toolCalls
            ?.filter((call) => call.name === "approve_plan")
            .map((call) => call.id) ?? [],
      ),
  );
  return messages.slice(start + 1).some(
    (message) =>
      message.role === "tool" &&
      !!message.toolCallId &&
      calls.has(message.toolCallId) &&
      (() => {
        try {
          return (
            (JSON.parse(message.content) as { approved?: unknown }).approved ===
            true
          );
        } catch {
          return false;
        }
      })(),
  );
}

export function planningExecutor(
  executor: AgentToolExecutor,
  initialApproved = false,
): AgentToolExecutor & { isApproved(): boolean } {
  let approved = initialApproved;
  const allowed = (name: string) => approved || PLAN_READ_TOOLS.has(name);
  return {
    isApproved: () => approved,
    definitions: (context?: ToolContext): readonly ToolDefinition[] =>
      executor.definitions(context).filter((tool) => allowed(tool.id)),
    guidance: (context) => executor.guidance(context),
    ...(executor.guidanceSources
      ? {
          guidanceSources: (context: ToolContext) =>
            executor.guidanceSources!(context),
        }
      : {}),
    title: (name) => executor.title(name),
    completedCall: (sessionId, callId) =>
      executor.completedCall(sessionId, callId),
    execute: async (
      call: ToolCall,
      context: ToolContext,
      maxResultBytes?: number,
    ) => {
      if (!allowed(call.name))
        throw new Error(`Tool ${call.name} is unavailable in plan mode`);
      const result = await executor.execute(call, context, maxResultBytes);
      if (call.name === "approve_plan" && !approved) {
        try {
          approved =
            (JSON.parse(result) as { approved?: unknown }).approved === true;
        } catch {
          /* Invalid result cannot grant access. */
        }
      }
      return result;
    },
  };
}
