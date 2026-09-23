import { expect, it } from "vitest";
import { withAnthropicCache } from "../apps/desktop/src/main/model/prompt-cache";
import { saveModelProfileSchema } from "../apps/desktop/src/main/ipc/schemas";

it("marks only the last user block without mutating signed thinking", () => {
  const messages = [
    { role: "user", content: [{ type: "text", text: "first" }] },
    {
      role: "assistant",
      content: [{ type: "thinking", thinking: "reason", signature: "signed" }],
    },
    {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "t", content: "result" }],
    },
  ];
  const before = JSON.stringify(messages);
  const result = withAnthropicCache(messages);
  expect(JSON.stringify(messages)).toBe(before);
  expect(result[1]).toBe(messages[1]);
  expect(result[2]).toMatchObject({
    content: [{ cache_control: { type: "ephemeral" } }],
  });
  expect(result[0]).toBe(messages[0]);
});

it("validates context limits at IPC", () => {
  const base = {
    name: "test",
    protocol: "openai-chat",
    baseUrl: "https://example.com",
    defaultModel: "m",
    models: ["m"],
  };
  expect(
    saveModelProfileSchema.parse({ ...base, contextInputBudget: 64000 })
      .contextInputBudget,
  ).toBe(64000);
  for (const contextInputBudget of [NaN, 1, 2_000_001, 20000.5])
    expect(
      saveModelProfileSchema.safeParse({ ...base, contextInputBudget }).success,
    ).toBe(false);
});
