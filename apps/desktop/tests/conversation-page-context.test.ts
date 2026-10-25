import { expect, it } from "vitest";
import type { Conversation, ToolContext } from "@anypal/contracts";
import { conversationPageContext } from "../src/main/plugin-surfaces/conversation-page-context";
const context: ToolContext = {
  sessionId: "child",
  projectId: "p",
  runId: "child-run",
  signal: new AbortController().signal,
};
const row = (id: string, parent?: string, projectId = "p") =>
  ({
    id,
    projectId,
    ...(parent ? { delegationSource: { parentSessionId: parent } } : {}),
  }) as Conversation;
it("shares only the verified root browser while retaining worker cancellation and run identity", async () => {
  const rows = [row("child", "parent"), row("parent", "root"), row("root")];
  const resolved = await conversationPageContext(context, async (id) =>
    rows.find((row) => row.id === id),
  );
  expect(resolved).toEqual({ ...context, sessionId: "root" });
  expect(resolved.signal).toBe(context.signal);
  expect(context.sessionId).toBe("child");
});
it.each(["missing", "cross-project", "deleted", "cycle"])(
  "rejects %s lineage",
  async (mode) => {
    const parent = row(
      "parent",
      mode === "cycle" ? "child" : undefined,
      mode === "cross-project" ? "other" : "p",
    );
    if (mode === "deleted") Object.assign(parent, { deletedAt: "2026-10-25" });
    const rows = [
      row("child", "parent"),
      ...(mode === "missing" ? [] : [parent]),
    ];
    await expect(
      conversationPageContext(context, async (id) =>
        rows.find((row) => row.id === id),
      ),
    ).rejects.toThrow();
  },
);
it("keeps ordinary and project-only contexts and respects cancellation", async () => {
  await expect(
    conversationPageContext({ ...context, sessionId: "" }, async () => null),
  ).resolves.toEqual({ ...context, sessionId: "" });
  await expect(
    conversationPageContext(context, async () => row("child")),
  ).resolves.toEqual(context);
  const controller = new AbortController();
  controller.abort();
  await expect(
    conversationPageContext(
      { ...context, signal: controller.signal },
      async () => row("child"),
    ),
  ).rejects.toThrow();
});
