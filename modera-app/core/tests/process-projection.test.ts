import { expect, it } from "vitest";
import type { ChatMessage } from "@modera/contracts";
import {
  groupTurns,
  isLiveFinalAnswer,
  projectProcess,
  splitProcessAtTool,
  partitionProcessInteractions,
} from "../apps/desktop/src/renderer/src/features/chat/processProjection";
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

it("places the plan boundary after research and before implementation tools", () => {
  const calls = [
    { id: "read", name: "filesystem_read", input: {} },
    { id: "approve", name: "approve_plan", input: { plan: "# Plan" } },
    { id: "write", name: "filesystem_create", input: {} },
  ];
  const items = projectProcess(
    [
      message("research", "Inspecting"),
      message("tools", "", { toolCalls: calls }),
      message("implementation", "Building"),
    ],
    true,
  ).items;
  const { before, after } = splitProcessAtTool(items, "approve");
  expect(
    before.flatMap((item) =>
      item.kind === "tools" ? item.calls.map((call) => call.id) : [item.id],
    ),
  ).toEqual(["research", "read"]);
  expect(
    after.flatMap((item) =>
      item.kind === "tools" ? item.calls.map((call) => call.id) : [item.id],
    ),
  ).toEqual(["write", "implementation"]);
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
