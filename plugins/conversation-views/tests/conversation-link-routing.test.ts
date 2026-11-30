import { expect, it } from "vitest";
import { resolveConversationMessageId } from "../ui/app/conversation-routing";

it("follows only a persisted user edit alias and prefers a direct saved identity", () => {
  const user = {
    id: "edited-user",
    role: "user" as const,
    content: "edited",
    previousLinkIds: ["original-user"],
    createdAt: "",
  };
  const assistant = {
    ...user,
    id: "reply",
    role: "assistant" as const,
    previousLinkIds: ["old-reply"],
  };
  const messages = [user, assistant];
  expect(resolveConversationMessageId(messages, "original-user", true)).toBe(
    "edited-user",
  );
  expect(
    resolveConversationMessageId(messages, "original-user", false),
  ).toBeUndefined();
  expect(
    resolveConversationMessageId(messages, "old-reply", true),
  ).toBeUndefined();
  expect(
    resolveConversationMessageId(
      [...messages, { ...user, id: "original-user" }],
      "original-user",
      true,
    ),
  ).toBe("original-user");
});
