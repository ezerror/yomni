import { expect, it, vi } from "vitest";
import { UiRegistry } from "../../../packages/plugin-host/src/ui-registry";

it("admits a plugin-owned header with no host button label or card content and dispatches its own action", async () => {
  const registry = new UiRegistry(() => true);
  const act = vi.fn();
  const lifetime = new AbortController();
  registry.register(
    "fixture",
    {
      id: "fixture.entry",
      slot: "yomni.conversation.header",
      hostRenderer: "entry",
      requiredPermissions: [],
      actions: ["open-own-panel"],
      act,
      actionLimits: { maxValueChars: 16000 },
      render: async () => ({
        title: "Entry",
        children: [],
        data: { ready: true },
      }),
    },
    lifetime.signal,
  );
  const request = { id: "fixture.entry", sessionId: "s", locale: "zh-CN" };
  const context = {
    projectId: "p",
    sessionId: "s",
    runId: "ui",
    signal: lifetime.signal,
  };
  await expect(registry.request(request, context)).resolves.toMatchObject({
    children: [],
    data: { ready: true },
  });
  expect(registry.list("p")[0]?.hostRenderer).toBe("entry");
  await registry.request(
    { ...request, action: { id: "open-own-panel" } },
    context,
  );
  expect(act).toHaveBeenCalledOnce();
  lifetime.abort();
});

it("rejects legacy header frontends that require the removed host-owned card", () => {
  const registry = new UiRegistry(() => true);
  expect(() =>
    registry.register(
      "fixture",
      {
        id: "fixture.entry",
        slot: "yomni.conversation.header",
        frontend: "legacy",
        requiredPermissions: [],
        render: async () => ({ title: "Legacy", children: [] }),
      },
      new AbortController().signal,
    ),
  ).toThrow("Header entries must own their UI");
});
