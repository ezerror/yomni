import { it, expect } from "vitest";
import { ToolExecutor, ToolRegistry } from "@modera/agent-host";
import {
  openAiMessages,
  anthropicMessages,
} from "../apps/desktop/src/main/model/tool-wire";
import type { ChatMessage } from "@modera/contracts";
it("keeps bounded images outside text truncation and emits provider image blocks after a tool batch", async () => {
  const image = { mimeType: "image/png" as const, data: "aGVsbG8=" };
  const registry = new ToolRegistry();
  registry.register("test", {
    definition: {
      id: "capture",
      title: "Capture",
      description: "Capture",
      requiredPermissions: [],
      inputSchema: { type: "object" },
    },
    execute: async () => ({ title: "Screenshot", images: [image] }),
  });
  const executor = new ToolExecutor(registry, async () => true);
  const content = await executor.execute(
    { id: "one", name: "capture", input: {} },
    { sessionId: "s", runId: "r", signal: new AbortController().signal },
  );
  expect(content).toBe('{"title":"Screenshot"}');
  expect(executor.completedCall("s", "one")?.images).toEqual([image]);
  const messages: ChatMessage[] = [
    {
      id: "1",
      role: "tool",
      toolCallId: "one",
      content,
      images: [image],
      createdAt: "",
    },
    { id: "2", role: "tool", toolCallId: "two", content: "ok", createdAt: "" },
  ];
  const openai = openAiMessages(messages);
  expect(openai.map((item) => item.role)).toEqual(["tool", "tool", "user"]);
  expect(JSON.stringify(openai)).toContain("image_url");
  expect(JSON.stringify(anthropicMessages(messages))).toContain(
    '"media_type":"image/png"',
  );
});
