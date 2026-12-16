import { expect, it } from "vitest";
import type { ChatMessage } from "@yomni/contracts";
import {
  compactActivity,
  groupTurns,
  isLiveFinalAnswer,
  projectProcess,
  partitionProcessInteractions,
} from "../ui/features/chat/processProjection";
const message = (
  id: string,
  content: string,
  extra: Partial<ChatMessage> = {},
): ChatMessage => ({ id, role: "assistant", content, createdAt: "", ...extra });
it("keeps interleaved interactions outside collapsible activity in chronological order", () => {
  const calls = ["read", "ask", "write", "ask-again", "verify"].map((id) => ({
    id,
    name: id,
    input: {},
  }));
  const items = projectProcess(
    [
      message("thinking", "", { thinking: "Inspect" }),
      message("batch", "", { toolCalls: calls }),
    ],
    true,
  ).items;
  const sections = partitionProcessInteractions(items, (call) =>
    call.name.startsWith("ask"),
  );
  expect(sections.map((section) => section.kind)).toEqual([
    "activity",
    "interaction",
    "activity",
    "interaction",
    "activity",
  ]);
  expect(
    sections.flatMap((section) =>
      section.kind === "interaction"
        ? [section.call.id]
        : section.items.flatMap((item) =>
            item.kind === "tools"
              ? item.calls.map((call) => call.id)
              : [item.id],
          ),
    ),
  ).toEqual([
    "thinking-thinking",
    "read",
    "ask",
    "write",
    "ask-again",
    "verify",
  ]);
  expect(items[1]?.kind === "tools" && items[1].calls).toEqual(calls);
});
it("shows one tool card while persisted and live snapshots overlap", () => {
  const call = { id: "spawn", name: "subagent_spawn", input: {} };
  const projected = projectProcess(
    [
      message("saved", "", { toolCalls: [call] }),
      message("snapshot", "", { toolCalls: [call] }),
    ],
    true,
  );
  expect(
    projected.items.flatMap((item) =>
      item.kind === "tools" ? item.calls : [],
    ),
  ).toEqual([call]);
  const user = message("user", "task", { role: "user" });
  expect(
    groupTurns([
      user,
      message("saved", "", { toolCalls: [call] }),
      user,
      message("saved", "", { toolCalls: [call] }),
    ]),
  ).toHaveLength(1);
});

it("keeps the interruption on its originating turn and hides the continuation input", () => {
  const user = message("question", "original question", { role: "user" });
  const partial = message("partial", "work already done");
  const steer = message("steer", "follow-up", { role: "user" });
  const result = message("result", "continued response");
  expect(groupTurns([
    user, partial, steer,
    message("interruption", "", {
      role: "system",
      runInterruption: { startMessageId: user.id, status: "interrupted" },
    }),
    message("continuation", "", {
      role: "system",
      continuationOf: "original" as NonNullable<ChatMessage["continuationOf"]>,
    }),
    result,
  ])).toEqual([
    { id: "question", user, steps: [partial], interruption: "interrupted" },
    { id: "steer", user: steer, steps: [] },
    { id: "continuation", steps: [result] },
  ]);
});

it("places ordered activity by start position even when archived in completion order", () => {
  const sourceRunId = "native-run" as ChatMessage["sourceRunId"];
  const { items, final } = projectProcess(
    [
      message("second", "Writing", {
        phase: "commentary",
        sourceRunId,
        activityOrder: 2,
      }),
      message("third", "", {
        thinking: "Check",
        phase: "commentary",
        sourceRunId,
        activityOrder: 3,
      }),
      message("first", "", {
        sourceRunId,
        activityOrder: 1,
        toolCalls: [{ id: "list", name: "cli.commandExecution", input: {} }],
      }),
      message("answer", "Done", { phase: "final_answer" }),
    ],
    false,
  );
  expect(items.map((item) => item.id)).toEqual([
    "list-tools",
    "second",
    "third-thinking",
  ]);
  expect(final?.id).toBe("answer");
});

it("keeps the final answer visible while an ordered command settles", () => {
  expect(
    isLiveFinalAnswer(
      message("answer", "Done", {
        phase: "final_answer",
        toolCalls: [
          {
            id: "cmd",
            name: "cli.commandExecution",
            input: {},
            activityOrder: 1,
          },
        ],
      }),
    ),
  ).toBe(true);
});

it("keeps unphased text in the process until the round completes", () => {
  const progress = message("live", "Searching now");
  expect(isLiveFinalAnswer(progress)).toBe(false);
  expect(projectProcess([progress], true).items[0]?.id).toBe("live");
  const withTools = {
    ...progress,
    toolCalls: [{ id: "call", name: "search", input: {} }],
  };
  expect(isLiveFinalAnswer(withTools)).toBe(false);
  expect(
    projectProcess([withTools], true).items.map((item) => item.kind),
  ).toEqual(["message", "tools"]);
  expect(isLiveFinalAnswer({ ...progress, phase: "commentary" })).toBe(false);
  expect(isLiveFinalAnswer({ ...progress, phase: "final_answer" })).toBe(true);
  expect(isLiveFinalAnswer({ ...withTools, phase: "final_answer" })).toBe(
    false,
  );
  expect(projectProcess([progress], false).final?.id).toBe("live");
});

it("keeps worker reports in their original user turn", () => {
  const report = message("report", "host envelope", {
    role: "user",
    delegationReport: {
      name: "Explorer",
      status: "completed",
      report: "evidence",
      sessionId: "child" as never,
      parentRunId: "run" as never,
    },
  });
  const turns = groupTurns([
    message("user", "task", { role: "user" }),
    message("progress", "working"),
    report,
    message("final", "done"),
  ]);
  expect(turns).toHaveLength(1);
  expect(turns[0]?.steps.map((message) => message.id)).toEqual([
    "progress",
    "report",
    "final",
  ]);
});

it("keeps commentary as body text, merges consecutive tool rounds, and renders final once", () => {
  const raw = [
    message("a", "Inspecting project", {
      thinking: "Plan",
      toolCalls: [{ id: "c1", name: "filesystem_read", input: {} }],
    }),
    message("b", "", {
      toolCalls: [{ id: "c2", name: "grep_search", input: {} }],
    }),
    message("c", "Applying the fix", {
      toolCalls: [{ id: "c3", name: "workspace_edit", input: {} }],
    }),
    message("d", "Done", { thinking: "Verified" }),
  ];
  const before = JSON.stringify(raw);
  const result = projectProcess(raw, false);
  expect(result.final?.id).toBe("d");
  expect(result.items.map((i) => i.kind)).toEqual([
    "message",
    "message",
    "tools",
    "message",
    "tools",
    "message",
  ]);
  expect(
    result.items
      .filter((i) => i.kind === "message")
      .map((i) => i.message.content),
  ).toEqual(["", "Inspecting project", "Applying the fix", ""]);
  const first = result.items[2]!;
  expect(first.kind === "tools" && first.calls.map((c) => c.id)).toEqual([
    "c1",
    "c2",
  ]);
  expect(JSON.stringify(raw)).toBe(before);
});

it("does not call a provider commentary phase a final answer", () => {
  expect(
    projectProcess(
      [message("a", "Still working", { phase: "commentary" })],
      false,
    ).final,
  ).toBeUndefined();
  expect(projectProcess([message("a", "Done")], false).final?.content).toBe(
    "Done",
  );
  expect(
    projectProcess([message("a", "Streaming")], true).final,
  ).toBeUndefined();
});

it("places thought before commentary and tools", () => {
  const r = projectProcess(
    [
      message("a", "progress", {
        thinking: "plan",
        toolCalls: [{ id: "c", name: "read", input: {} }],
      }),
    ],
    true,
  );
  expect(
    r.items.map((i) =>
      i.kind === "message" ? i.message.thinking || i.message.content : "tools",
    ),
  ).toEqual(["plan", "progress", "tools"]);
});

it("reuses historical thinking and commentary view objects across live updates", () => {
  const saved = Object.freeze(
    message("saved", "Saved commentary", {
      thinking: "Long saved reasoning",
      toolCalls: [{ id: "tool", name: "read", input: {} }],
    }),
  );
  const first = projectProcess([saved, message("live", "First chunk")], true);
  const next = projectProcess(
    [saved, message("live", "First chunk, second chunk")],
    true,
  );
  const firstViews = first.items.filter((item) => item.kind === "message");
  const nextViews = next.items.filter((item) => item.kind === "message");
  expect(firstViews[0]?.message).toBe(nextViews[0]?.message);
  expect(firstViews[1]?.message).toBe(nextViews[1]?.message);
  expect(firstViews[0]?.message).not.toBe(firstViews[1]?.message);
  expect(nextViews[0]?.message).toMatchObject({
    id: "saved",
    thinking: "Long saved reasoning",
    content: "",
    toolCalls: [],
  });
  expect(nextViews[1]?.message).toMatchObject({
    id: "saved",
    thinking: "",
    content: "Saved commentary",
    toolCalls: saved.toolCalls,
  });
  expect(saved.thinking).toBe("Long saved reasoning");
  expect(saved.content).toBe("Saved commentary");
  expect(saved.toolCalls).toHaveLength(1);
});

it("invalidates projected views when a message with the same ID is replaced", () => {
  const saved = message("same-id", "Original", {
    thinking: "First thought",
    phase: "commentary",
  });
  const changed = {
    ...saved,
    content: "Corrected",
    thinking: "Updated thought",
  };
  const before = projectProcess([saved], false);
  const after = projectProcess([changed], false);
  expect(before.items.map((item) => item.id)).toEqual(
    after.items.map((item) => item.id),
  );
  const oldViews = before.items.filter((item) => item.kind === "message");
  const newViews = after.items.filter((item) => item.kind === "message");
  expect(newViews[0]?.message).not.toBe(oldViews[0]?.message);
  expect(newViews[1]?.message).not.toBe(oldViews[1]?.message);
  expect(newViews[0]?.message.thinking).toBe("Updated thought");
  expect(newViews[1]?.message.content).toBe("Corrected");
  const final = message("final", "Done", { thinking: "Verified" });
  const completed = projectProcess([changed, final], false);
  expect(completed.final).toBe(final);
  expect(
    completed.items.filter(
      (item) => item.kind === "message" && item.id === "final",
    ),
  ).toHaveLength(0);
});

it("folds interleaved summaries into the adjacent tools without touching search history or live previews", () => {
  const step = (id: string) => message(id, "", {
    thinking: "Check " + id, toolCalls: [{ id, name: "web_search", input: {} }],
  });
  const original = projectProcess([
    step("one"), step("two"), message("progress", "I found it."),
    step("three"), message("tail", "", { thinking: "Looking further" }),
  ], true).items;
  const visible = compactActivity(original, "tail");
  expect(visible).toMatchObject([
    { kind: "tools", calls: [{ id: "one" }, { id: "two" }], thoughts: [{ id: "one" }, { id: "two" }] },
    { kind: "message", id: "progress" },
    { kind: "tools", calls: [{ id: "three" }], thoughts: [{ id: "three" }] },
    { kind: "message", id: "tail-thinking" },
  ]);
  expect(original).toHaveLength(8);
  expect(compactActivity(original).at(-1)).toMatchObject({ thoughts: [{ id: "three" }, { id: "tail" }] });
});

it("anchors an interrupted command-only turn separately from the preceding conversation", () => {
  const question = message("user", "before", { role: "user" });
  const answer = message("done", "complete");
  const call = message("command", "", { toolCalls: [{ id: "x", name: "cli.commandExecution", input: {} }] });
  const end = message("result", "", { role: "tool", toolCallId: "x", outcome: "cancelled" });
  const marker = message("stopped", "", { runInterruption: { status: "interrupted", startMessageId: call.id } });
  expect(groupTurns([question, answer, call, end, marker])).toEqual([
    { id: question.id, user: question, steps: [answer] },
    { id: call.id, steps: [call, end], interruption: "interrupted" },
  ]);
});
