import { expect, it } from "vitest";
import {
  indexToolResults,
  toolResult,
  toolTarget,
  toolMetric,
  toolPlainText,
  projectField,
} from "../ui/features/chat/toolPresentation";
import type { ChatMessage } from "@yomni/contracts";

it("uses only text-only tool results for plain text presentation", () => {
  const text = { type: "text", text: "a\nb" };
  expect(toolPlainText({ content: [text, { type: "text", text: "c" }] })).toBe("a\nb\nc");
  expect(toolPlainText({ content: [text, { type: "image", mimeType: "image/png" }] })).toBeUndefined();
  expect(toolPlainText({ content: [text], structuredContent: { count: 1 } })).toBeUndefined();
  expect(toolPlainText({ content: [text], isError: true })).toBeUndefined();
});

it("pairs results by call ID and projects generic tools without plugin-specific rules", () => {
  const result: ChatMessage = {
    id: "r1",
    role: "tool",
    toolCallId: "c1",
    content: '{"error":"denied"}',
    createdAt: "",
  };
  expect(indexToolResults([result]).get("c1")).toBe(result);
  expect(toolResult(result)).toEqual({ failed: true, preview: "denied" });
  expect(toolResult({ ...result, content: "plain output" }).failed).toBe(false);
  expect(
    toolTarget({
      id: "c1",
      name: "any_plugin_tool",
      input: { command: "pwd" },
    }),
  ).toBe("pwd");
});

it("projects declared summary metrics without losing zero or Unicode characters", () => {
  const presentation = {
    icon: "globe",
    tone: "teal",
    kind: "web",
    metrics: [
      { path: "results", label: "来源", format: "count" },
      { path: "text", label: "字符", labelEn: "chars", format: "chars" },
    ],
  } as const;
  expect(toolMetric({ results: [] }, presentation)).toBe("0 来源");
  expect(toolMetric({ text: "A🌏中" }, presentation, false)).toBe("3 chars");
  expect(toolMetric({ results: "invalid" }, presentation)).toBe("");
  expect(projectField(Object.create({ secret: 1 }), "secret")).toBeUndefined();
  expect(projectField({ nested: { count: 2 } }, "nested.count")).toBe(2);
});

it("shows the call description before commands and result targets, including failed calls", () => {
  const call = {
    id: "c1",
    name: "any_plugin_tool",
    input: {
      command: "node tools/models/update-catalog.mjs",
      description: "刷新内置 models.dev 快照",
    },
  };
  const message: ChatMessage = {
    id: "r1",
    role: "tool",
    toolCallId: "c1",
    createdAt: "",
    content:
      '{"error":"INVALID_ARGUMENTS: data must NOT have additional properties"}',
    outcome: "failed",
  };
  expect(toolTarget(call)).toBe(call.input.description);
  expect(
    toolTarget(call, message, {
      icon: "terminal",
      tone: "teal",
      kind: "terminal",
      targets: ["command"],
    }),
  ).toBe(call.input.description);
  expect(
    toolTarget(call, { ...message, content: '{"path":"output.log"}' }),
  ).toBe(call.input.description);
  expect(
    toolTarget({ ...call, input: { ...call.input, description: "  " } }),
  ).toBe(call.input.command);
});
