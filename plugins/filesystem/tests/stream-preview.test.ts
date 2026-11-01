import { describe, expect, it } from "vitest";
import type { ToolContext } from "@anypal/plugin-sdk/agent";
import { StreamingFilePreview } from "../src/stream-preview";

const context: ToolContext = {
  sessionId: "session",
  runId: "run",
  toolCallId: "call",
  signal: new AbortController().signal,
};

describe("streaming file preview", () => {
  it("decodes fragmented JSON and updates line counts before arguments close", () => {
    const preview = new StreamingFilePreview();
    expect(
      preview.accept("create", '{"path":"a.ts","content":"one\\n', context),
    ).toMatchObject({
      path: "a.ts",
      text: "one\n",
      added: 2,
      removed: 0,
    });
    expect(preview.accept("create", 'two"}', context)).toMatchObject({
      text: "one\ntwo",
      added: 2,
    });
  });

  it("clears cancelled calls and keeps replacement estimates separate", () => {
    const preview = new StreamingFilePreview();
    expect(
      preview.accept(
        "edit",
        JSON.stringify({
          path: "a.ts",
          searchContent: "one\ntwo",
          replaceContent: "one\nnew\ntwo",
        }),
        context,
      ),
    ).toMatchObject({ added: 1, removed: 0 });
    preview.clear(context);
    expect(
      preview.accept("create", '{"path":"b.ts","content":"x', context),
    ).toMatchObject({
      path: "b.ts",
      text: "x",
    });
  });
});
