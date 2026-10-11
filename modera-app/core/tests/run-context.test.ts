import { expect, test } from "vitest";
import type { ChatMessage } from "@modera/contracts";
import { selectRunContext } from "../apps/desktop/src/main/services/run-context";

const message = (
  id: string,
  role: ChatMessage["role"],
  content: string,
): ChatMessage => ({ id, role, content, createdAt: "now" });
test("compiled input excludes old transcript without mutating stored messages", () => {
  const history: ChatMessage[] = [
    message("old", "user", "UNSELECTED_SECRET"),
    message("answer", "assistant", "old answer"),
    {
      ...message("new", "user", "selected evidence and current question"),
      contextMode: "compiled",
    },
  ];
  expect(selectRunContext(history)).toEqual({
    messages: [history[2]],
    compiled: true,
  });
  expect(history).toHaveLength(3);
});
test("ordinary input keeps native history even after an earlier compiled turn", () => {
  const history: ChatMessage[] = [
    { ...message("old", "user", "compiled evidence"), contextMode: "compiled" },
    message("answer", "assistant", "answer"),
    message("new", "user", "ordinary followup"),
  ];
  expect(selectRunContext(history)).toEqual({
    messages: history,
    compiled: false,
  });
});
