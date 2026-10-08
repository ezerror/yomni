import { describe, expect, it } from "vitest";
import { executionModeInstructions } from "../apps/desktop/src/main/services/execution-mode";
import { extractProposedPlan, planDocumentTitle } from "../apps/desktop/src/renderer/src/features/chat/plan-document";

describe("plan document", () => {
  it("requires a final plan document and leaves implementation behind user confirmation", () => {
    const instructions = executionModeInstructions("plan");
    expect(instructions).toContain("<proposed_plan>");
    expect(instructions).toContain("separate confirmation action");
    expect(instructions).toContain("creating a todo app is sufficient to produce a plan");
    expect(instructions).toContain("Choose pragmatic defaults");
    expect(instructions).toContain("use ask_user_question when it is available");
  });

  it("extracts complete plans but does not approve ordinary replies or questions", () => {
    expect(extractProposedPlan("Preface\n<proposed_plan>\n# Build a todo app\n\nVerify it works.\n</proposed_plan>\nAfterword"))
      .toBe("# Build a todo app\n\nVerify it works.");
    expect(extractProposedPlan("Which framework should I use?")).toBeUndefined();
    expect(extractProposedPlan("<proposed_plan>unfinished")).toBeUndefined();
    expect(planDocumentTitle("# Build a todo app\n\nSummary", "Plan")).toBe("Build a todo app");
    expect(planDocumentTitle("Summary only", "Plan")).toBe("Plan");
  });
});
