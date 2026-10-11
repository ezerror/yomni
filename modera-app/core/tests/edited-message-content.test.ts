import { expect, test } from "vitest";
import { editedMessageContent } from "../apps/desktop/src/shared/edited-message-content";

const user = {
  role: "user" as const,
  contextMode: "compiled" as const,
  contextInput: "Original",
  content: "Original\n\n[Context: source]\nExact original evidence",
};
test("editing replaces original intent and preserves compiled evidence exactly once", () => {
  expect(editedMessageContent(user, " Edited question ")).toEqual({
    content: "Edited question\n\n[Context: source]\nExact original evidence",
    contextInput: "Edited question",
  });
  expect(editedMessageContent(user, user.contextInput).content).toBe(
    user.content,
  );
  expect(user.contextInput).toBe("Original");
});
test("an original question containing context-like prose has a metadata-defined boundary", () => {
  const question = "Question\n\n[Context: user prose]\nNot evidence";
  expect(
    editedMessageContent(
      {
        ...user,
        contextInput: question,
        content: `${question}\n\nReal evidence`,
      },
      "New",
    ),
  ).toEqual({ content: "New\n\nReal evidence", contextInput: "New" });
});
test("ordinary, assistant and legacy messages keep their existing edit semantics", () => {
  expect(editedMessageContent({ role: "user", content: "Old" }, "New")).toEqual(
    { content: "New" },
  );
  expect(editedMessageContent({ ...user, role: "assistant" }, "New")).toEqual({
    content: "New",
  });
  expect(
    editedMessageContent(
      { role: "user", content: "Old", contextMode: "compiled" },
      "New",
    ),
  ).toEqual({ content: "New" });
});
test("empty original input retains evidence and malformed or oversized compiled input is rejected", () => {
  expect(
    editedMessageContent(
      { ...user, contextInput: "", content: "Evidence" },
      "Question",
    ),
  ).toEqual({ content: "Question\n\nEvidence", contextInput: "Question" });
  expect(() =>
    editedMessageContent({ ...user, content: "Different original" }, "New"),
  ).toThrow("does not match");
  expect(() => editedMessageContent(user, "x".repeat(100000))).toThrow(
    "budget",
  );
});
