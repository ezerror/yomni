import { expect, it } from "vitest";
import { runFailureMessage } from "../src/main/services/run-failure-message";

it.each(["TOKEN", "TIME", "STEP"])(
  "explains %s budget exhaustion and recovery",
  (kind) => {
    const message = runFailureMessage(new Error(`RUN_${kind}_BUDGET_EXCEEDED`));
    expect(message).not.toContain("BUDGET_EXCEEDED");
    expect(message).toContain("发送消息继续");
    expect(message).toContain("新建会话");
  },
);
it("handles step counts without changing unrelated errors", () => {
  expect(
    runFailureMessage(new Error("RUN_STEP_BUDGET_EXCEEDED (100)")),
  ).toContain("步数");
  expect(runFailureMessage(new Error("Provider unavailable"))).toBe(
    "Provider unavailable",
  );
});
