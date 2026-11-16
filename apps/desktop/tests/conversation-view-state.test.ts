import { expect, test } from "vitest";
import { UiRegistry } from "../../../packages/plugin-host/src/ui-registry";
import { conversationViewStateSchema } from "../src/main/plugin-surfaces/policy";
test("conversation workbenches validate read-only content presence", async () => {
  const registry = new UiRegistry(() => true);
  const context = {
    sessionId: "one",
    projectId: "p",
    runId: "ui",
    signal: new AbortController().signal,
  };
  let invalid = false;
  const contribution = {
    id: "example.canvas.workbench",
    slot: "yomni.ui.workbench" as const,
    hostRenderer: "workbench",
    workbench: { title: "Canvas", icon: "box" as const },
    requiredPermissions: ["yomni.history.read" as const],
    conversationView: { title: "Canvas", placement: "workbench" as const },
    render: async () => ({
      title: "Canvas",
      conversationView: {
        hasContent: invalid ? ("false" as unknown as boolean) : false,
      },
      children: [],
    }),
  };
  registry.register("example.canvas", contribution, context.signal);
  const request = {
    id: contribution.id,
    sessionId: context.sessionId,
    locale: "en",
  };
  expect(await registry.request(request, context)).toMatchObject({
    conversationView: { hasContent: false },
  });
  invalid = true;
  await expect(registry.request(request, context)).rejects.toThrow();
});
test("accepts public display snapshots and rejects unpublished status or policy fields", () => {
  const state = {
    sessionId: "session",
    omittedMessages: 0,
    messages: [{ id: "answer", role: "assistant", text: "Answer" }],
    run: { startMessageId: "question", status: "cancelled" },
    actor: { kind: "role", name: "Reviewer" },
  };
  expect(conversationViewStateSchema.parse(state)).toEqual(state);
  expect(() =>
    conversationViewStateSchema.parse({
      ...state,
      run: { ...state.run, status: "invented" },
    }),
  ).toThrow();
  expect(() =>
    conversationViewStateSchema.parse({
      ...state,
      actor: { ...state.actor, prompt: "not allowed" },
    }),
  ).toThrow();
});
