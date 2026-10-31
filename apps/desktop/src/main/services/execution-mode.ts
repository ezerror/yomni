import type { StartRunInput } from "@anypal/contracts";

/** Some models omit the internal marker while explicitly reporting verified completion. */
export function goalCompletionSignal(content: string): boolean {
  const text = content.trim();
  if (text.endsWith("[[PAL_GOAL_COMPLETE]]")) return true;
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
  if (mode === "goal")
    return "Goal mode is active. Pursue the user's outcome through implementation and verification. Keep track of what remains, check the result against concrete evidence, and report completion only when the outcome is verified. If the outcome is verified, end the final answer with the exact token [[PAL_GOAL_COMPLETE]]. Otherwise explain remaining work or the blocker. Do not emit the completion token for a partial result.";
  return undefined;
}
