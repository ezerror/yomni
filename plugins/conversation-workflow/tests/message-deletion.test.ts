import { expect, it } from "vitest";
import type {
  ChatMessage,
  Conversation,
  SessionId,
  RunId,
} from "@anypal/contracts";
import { planMessageDeletion } from "../src/message-deletion";
import { randomUUID } from "node:crypto";
const NOW = "2026-11-01T00:00:00.000Z";
const RUN_ID = randomUUID() as RunId;

const message = (
  id: string,
  role: ChatMessage["role"],
  extra: Partial<ChatMessage> = {},
): ChatMessage => ({ id, role, content: id, createdAt: NOW, ...extra });
const conversation = (
  messages: ChatMessage[],
  pendingInputs: ChatMessage[] = [],
): Conversation => ({
  id: randomUUID() as SessionId,
  projectId: "p",
  title: "t",
  createdAt: NOW,
  updatedAt: NOW,
  messages,
  pendingInputs,
});

it("previews the containing user turn from any message without mutating history", () => {
  const value = conversation([
    message("system", "system"),
    message("u", "user"),
    message("call", "assistant", {
      toolCalls: [{ id: "c", name: "read", input: {} }],
    }),
    message("result", "tool", { toolCallId: "c" }),
    message("a", "assistant"),
    message("next", "user"),
    message("answer", "assistant"),
  ]);
  const before = structuredClone(value);
  for (const id of ["u", "call", "result", "a"])
    expect(planMessageDeletion(value, id).messageIds).toEqual([
      "u",
      "call",
      "result",
      "a",
    ]);
  expect(planMessageDeletion(value, "answer").messageIds).toEqual([
    "next",
    "answer",
  ]);
  expect(value).toEqual(before);
});

it("deletes delegated reports with their originating user turn", () => {
  const report = message("report", "user", {
    delegationReport: {
      name: "Explorer",
      status: "completed",
      report: "evidence",
      sessionId: "child" as SessionId,
      parentRunId: "run" as RunId,
    },
  });
  const value = conversation([
    message("u", "user"),
    message("progress", "assistant"),
    report,
    message("final", "assistant"),
    message("next", "user"),
  ]);
  expect(planMessageDeletion(value, "final").messageIds).toEqual([
    "u",
    "progress",
    "report",
    "final",
  ]);
});

it("rejects missing targets, system preambles and split or incomplete tools", () => {
  expect(() => planMessageDeletion(conversation([]), "missing")).toThrowError(
    expect.objectContaining({ code: "NOT_FOUND", source: "message-deletion" }),
  );
  expect(() =>
    planMessageDeletion(
      conversation([
        message("u", "user"),
        message("c", "assistant", {
          toolCalls: [{ id: "x", name: "read", input: {} }],
        }),
      ]),
      "u",
    ),
  ).toThrowError(
    expect.objectContaining({
      code: "INVALID_STATE",
      source: "message-deletion-tools",
    }),
  );
  expect(() =>
    planMessageDeletion(conversation([message("s", "system")]), "s"),
  ).toThrow("no user turn");
  expect(() => planMessageDeletion(conversation([]), "missing")).toThrow(
    "unavailable",
  );
  const call = message("c", "assistant", {
    toolCalls: [{ id: "tool", name: "read", input: {} }],
  });
  const result = message("r", "tool", { toolCallId: "tool" });
  expect(() =>
    planMessageDeletion(conversation([message("u", "user"), call]), "u"),
  ).toThrow("incomplete");
  const split = conversation([
    message("u", "user"),
    call,
    message("v", "user"),
    result,
  ]);
  expect(() => planMessageDeletion(split, "u")).toThrow("incomplete");
  expect(() => planMessageDeletion(split, "v")).toThrow("incomplete");
});

it("only proposes attachment cleanup when no remaining message or queue references it", () => {
  const file = (id: string) => ({
    id,
    name: id,
    size: 1,
    mimeType: "text/plain",
  });
  const value = conversation(
    [
      message("u", "user", {
        attachments: [
          file("shared"),
          file("queued"),
          file("unique"),
          file("unique"),
        ],
      }),
      message("v", "user", { attachments: [file("shared")] }),
    ],
    [message("q", "user", { attachments: [file("queued")] })],
  );
  expect(planMessageDeletion(value, "u").attachmentIds).toEqual(["unique"]);
});
