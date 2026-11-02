import { expect, it } from "vitest";
import { stageState } from "../src/frontend/features/chat/stage-state";
import { emptyStream } from "../src/frontend/features/chat/useRunStreams";
it("stops completed tools and preserves cancellation instead of celebrating", () => {
  const call = { id: "t", name: "web_search", input: {} };
  const stream = { ...emptyStream, runId: "r" as never, toolCalls: [call] };
  expect(stageState(stream, false, "", "light").phase).toBe("tools");
  expect(
    stageState(
      { ...stream, toolResults: new Map([["t", {} as never]]) },
      false,
      "",
      "light",
    ),
  ).toMatchObject({ phase: "thinking", tools: [] });
  expect(
    stageState({ ...emptyStream, outcome: "cancelled" }, false, "", "light")
      .phase,
  ).toBe("cancelled");
  expect(
    stageState({ ...emptyStream, outcome: "completed" }, false, "", "light")
      .phase,
  ).toBe("completed");
  expect(stageState(stream, true, "", "light").phase).toBe("waiting");
  expect(stageState(stream, true, "failure", "light").phase).toBe("failed");
});
