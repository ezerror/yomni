import type { ChatMessage, ModelRequest } from "@yomni/contracts";
import { expect, it } from "vitest";
import { CliToolProjection } from "../src/tool-projection";

it("ORCA Codex patch restores file metadata when the completed item omits changes", async () => {
  const messages: ChatMessage[] = [];
  const projection = new CliToolProjection(
    "session" as ModelRequest["sessionId"],
    "run" as ModelRequest["runId"],
    async (items) => {
      messages.push(...structuredClone(items));
    },
    async () => {},
  );
  const changes = [
    {
      path: "/w/a.txt",
      kind: { type: "update", move_path: "/w/renamed.txt" },
      diff: "@@ -1 +1 @@\n-A\n+B\n",
    },
    { path: "/w/b.txt", kind: { type: "add" }, diff: "new\n" },
  ];
  const event = {
    type: "external-tool" as const,
    id: "patch",
    name: "fileChange",
    executionOrigin: "codex-native" as const,
  };
  await projection.accept({
    ...event,
    status: "running",
    input: { changes: [] },
  });
  await projection.accept({ ...event, status: "running", input: { changes } });
  await projection.accept({
    ...event,
    status: "completed",
    input: { changes: [] },
  });
  const restored = JSON.parse(JSON.stringify(messages)) as ChatMessage[];
  expect(restored[0]?.toolCalls).toMatchObject([
    { name: "cli.fileChange", input: { changes } },
  ]);
  expect(restored[1]).toMatchObject({
    role: "tool",
    outcome: "completed",
    toolCallId: restored[0]?.toolCalls?.[0]?.id,
  });
});
