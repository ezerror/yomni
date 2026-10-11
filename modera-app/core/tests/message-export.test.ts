import { describe, expect, it } from "vitest";
import { messageMarkdown } from "../apps/desktop/src/renderer/src/features/chat/message-export";

describe("message Markdown export", () => {
  it("preserves body without leaking reasoning or tool metadata", () => {
    const content = "中文 **answer**\n\n```js\nconst x = 1;\n```";
    expect(
      messageMarkdown({
        id: "m",
        role: "assistant",
        content,
        createdAt: "2026-09-26T00:00:00Z",
        thinking: "private",
      }),
    ).toBe(content);
  });
  it("lists attachments without making active Markdown links", () => {
    const result = messageMarkdown({
      id: "m",
      role: "user",
      content: "",
      createdAt: "2026-09-26T00:00:00Z",
      attachments: [
        {
          id: "secret-id",
          name: "[file](url)\n<script>",
          size: 12,
          mimeType: "text/plain",
        },
      ],
    });
    expect(result).toContain("files not included");
    expect(result).toContain("\\[file\\](url) \\<script\\> (12 bytes)");
    expect(result).not.toContain("secret-id");
  });
});
