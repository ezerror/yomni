import type { StartRunInput } from "@yomni/contracts";
export function executionModeInstructions(
  mode: StartRunInput["executionMode"],
): string | undefined {
  if (mode === "goal")
    return "Goal mode is active. Pursue the user's outcome through implementation and verification. Keep track of what remains, check the result against concrete evidence, and report completion only when the outcome is verified. If the outcome is verified, end the final answer with the exact token [[YOMNI_GOAL_COMPLETE]]. Otherwise explain remaining work or the blocker. Do not emit the completion token for a partial result.";
  return undefined;
}
