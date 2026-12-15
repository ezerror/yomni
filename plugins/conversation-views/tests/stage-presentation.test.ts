import { expect, it, vi } from "vitest";
import { stagePresentation } from "../ui/features/chat/stage-presentation";
import { emptyStream } from "../ui/features/chat/useRunStreams";
import type { ChatMessage } from "@yomni/contracts";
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
    "checking",
    "已完成 · 查资料",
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

it("keeps ordered live activity and tool outcomes in sync with the transcript", () => {
  const call = (id: string) => ({ id, name: id, input: { raw: "private" } });
  const error = message("result", "tool", "private output", {
    toolCallId: "check",
    outcome: "failed",
  });
  const steps = message("a", "assistant", "", {
    toolCalls: [call("check"), call("cancel")],
  });
  const live = message("live", "assistant", "", {
    sourceRunId: "run",
    toolCalls: [call("check"), { ...call("read"), activityOrder: 1 }],
  });
  const data = stagePresentation({
    ...input,
    locale: "en",
    live,
    messages: [steps, error],
    stream: {
      ...emptyStream,
      runId: "run",
      activityMessages: [
        steps,
        message("progress", "assistant", "Looking", {
          phase: "commentary",
          activityOrder: 2,
          sourceRunId: "run",
        }),
      ],
      toolResults: new Map([
        [
          "cancel",
          message("cancelled", "tool", "private", { outcome: "cancelled" }),
        ],
      ]),
    },
  });
  expect(data.activity.map((item) => item.text)).toEqual([
    "Failed · check",
    "Interrupted · cancel",
    "Running · read",
    "Looking",
  ]);
  expect(data.results).toEqual([]);
  expect(JSON.stringify(data)).not.toContain("private");
});
