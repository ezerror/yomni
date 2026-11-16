import { it, expect } from "vitest";
import { ToolExecutor, ToolRegistry } from "@yomni/tool-runtime";
import {
  openAiMessages,
  anthropicMessages,
} from "../../../tools/test-fixtures/model-wire";
import type { ChatMessage } from "@yomni/contracts";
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
  const openai = await openAiMessages(messages);
  expect(openai.map((item) => item.role)).toEqual(["tool", "tool", "user"]);
  expect(JSON.stringify(openai)).toContain("image_url");
  expect(JSON.stringify(await anthropicMessages(messages))).toContain(
    '"media_type":"image/png"',
  );
});
it("allows larger generation images only for the imagegen owner, preserving screenshot limits", async () => {
  for (const owner of ["yomni.imagegen", "other"]) {
    const registry = new ToolRegistry();
    const image = {
      mimeType: "image/png" as const,
      data: "a".repeat(1_000_004),
    };
    registry.register(owner, {
      definition: {
        id: "image_generate",
        title: "Image",
        description: "Image",
        requiredPermissions: [],
        inputSchema: { type: "object" },
      },
      execute: async () => ({
        path: "generated-images/image.png",
        images: [image],
      }),
    });
    const executor = new ToolExecutor(registry, async () => true);
    const content = await executor.execute(
      { id: "one", name: "image_generate", input: {} },
      { sessionId: "s", runId: "r", signal: new AbortController().signal },
    );
    if (owner === "yomni.imagegen")
      expect(executor.completedCall("s", "one")?.images).toEqual([image]);
    else {
      expect(content).toContain("INVALID_TOOL_IMAGES");
      expect(executor.completedCall("s", "one")?.images).toBeUndefined();
    }
  }
});
