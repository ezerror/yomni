import { expect, it, vi } from "vitest";
import { stagePresentation } from "../apps/desktop/src/renderer/src/features/chat/stage-presentation";
import { emptyStream } from "../apps/desktop/src/renderer/src/features/chat/useRunStreams";
import type { ChatMessage } from "@modera/contracts";
vi.stubGlobal("document", { hidden: false });
const input = {
  contextId: "one",
  locale: "zh-CN",
  placement: "immersive" as const,
  composerHeight: 120,
  messages: [] as ChatMessage[],
  stream: emptyStream,
  waiting: false,
  error: "",
  theme: "light" as const,
};
const message = (
  id: string,
  role: ChatMessage["role"],
  content: string,
  extra = {},
): ChatMessage => ({ id, role, content, createdAt: "", ...extra });
it("projects real activity without raw tool inputs/results and never treats commentary as a letter", () => {
  const messages = [
    message("u", "user", "question"),
    message("a", "assistant", "checking", {
      phase: "commentary",
      thinking: "thinking",
      toolCalls: [
        {
          id: "t",
          name: "search",
          title: "查资料",
          input: { secret: "private input" },
        },
      ],
    }),
    message("t", "tool", "private output", { toolCallId: "t" }),
    message("f", "assistant", "answer"),
  ];
  const data = stagePresentation({
    ...input,
    messages,
    stream: { ...emptyStream, outcome: "completed" },
  });
  expect(data.results).toEqual([{ id: "f", text: "answer" }]);
  expect(data.completionId).toBe("f");
  expect(data.activity.map((item) => item.text)).toEqual([
    "question",
    "thinking",
    "已完成 · 查资料",
    "checking",
  ]);
  expect(JSON.stringify(data)).not.toMatch(/private|secret/);
});
it("a new user turn, cancellation and draft cannot reopen an old completion", () => {
  const messages = [
    message("u", "user", "old"),
    message("a", "assistant", "old answer"),
    message("u2", "user", "new"),
  ];
  expect(
    stagePresentation({
      ...input,
      messages,
      stream: { ...emptyStream, outcome: "completed" },
    }).completionId,
  ).toBeNull();
  expect(
    stagePresentation({
      ...input,
      messages: messages.slice(0, 2),
      stream: { ...emptyStream, outcome: "cancelled" },
    }).completionId,
  ).toBeNull();
  expect(stagePresentation(input)).toMatchObject({
    results: [],
    activity: [],
    completionId: null,
    state: { phase: "idle" },
  });
});
