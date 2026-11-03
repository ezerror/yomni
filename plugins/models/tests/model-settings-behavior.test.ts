import { describe, expect, it } from "vitest";
import { isModelTaskCancelled } from "../ui/model-operation-errors";
import { refreshedModelCandidates } from "../ui/model-candidates";
describe("local model installation cancellation", () => {
  it("recognizes task cancellation across Electron errors without hiding ordinary failures", () => {
    expect(isModelTaskCancelled({ code: "TASK_CANCELLED" })).toBe(true);
    expect(
      isModelTaskCancelled(
        new Error(
          "Error invoking remote method 'models:install-local-embedding': Error: TASK_CANCELLED",
        ),
      ),
    ).toBe(true);
    expect(isModelTaskCancelled("TASK_CANCELLED")).toBe(true);
    expect(isModelTaskCancelled(new Error("TASK_FAILED"))).toBe(false);
    expect(isModelTaskCancelled(new Error("Could not download model"))).toBe(
      false,
    );
    expect(isModelTaskCancelled(null)).toBe(false);
  });
});

it("refreshes discovery while keeping selected and explicitly entered disabled models", () => {
  const discovered = ["fresh-chat", "embedding-in-name-but-chat-metadata"];
  expect(
    refreshedModelCandidates(discovered, ["selected"], ["manual-disabled"]),
  ).toEqual([...discovered, "selected", "manual-disabled"]);
});
