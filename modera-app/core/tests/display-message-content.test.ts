import { expect, test } from "vitest";
import { displayMessageContent } from "../apps/desktop/src/shared/conversation-identity";

test("input history restores original compiled questions without modifying evidence", () => {
  const message = {
    role: "user" as const,
    content: "Question\n\n[Context: source]\nEvidence",
    contextMode: "compiled" as const,
    contextInput: "Question",
  };
  expect(displayMessageContent(message)).toBe("Question");
  expect(message.content).toContain("Evidence");
  expect(displayMessageContent({ ...message, contextInput: "" })).toBe("");
});

test("ordinary and legacy messages retain their actual content", () => {
  expect(
    displayMessageContent({
      role: "user",
      content: "Ordinary [Context: text]",
    }),
  ).toBe("Ordinary [Context: text]");
  expect(
    displayMessageContent({
      role: "user",
      contextMode: "compiled",
      content: "Legacy",
    }),
  ).toBe("Legacy");
  expect(
    displayMessageContent({
      role: "assistant",
      contextMode: "compiled",
      contextInput: "Question",
      content: "Answer",
    }),
  ).toBe("Answer");
});
