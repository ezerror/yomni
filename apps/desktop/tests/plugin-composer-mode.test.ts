import { expect, it } from "vitest";
import { UiRegistry } from "../../../packages/plugin-host/src/ui-registry";

it("exposes a project composer mode before a conversation exists and revokes it with its owner", async () => {
  let available = true;
  let enabled = false;
  const registry = new UiRegistry(() => available);
  const signal = new AbortController().signal;
  const mode = { title: "Review", alias: "review", action: "toggle" };
  registry.register(
    "example.review",
    {
      id: "example.review.mode",
      slot: "pal.conversation.before-composer",
      scope: "project",
      requiredPermissions: [],
      composerMode: mode,
      actions: ["toggle"],
      act: async () => {
        enabled = !enabled;
      },
      render: async () => ({
        title: "Review",
        data: { enabled },
        children: [],
      }),
    },
    signal,
  );
  expect(registry.list("project")[0]).toMatchObject({
    composerMode: mode,
    scope: "project",
  });
  const context = { projectId: "project", sessionId: "", runId: "ui", signal };
  const request = {
    id: "example.review.mode",
    projectId: "project",
    sessionId: "",
    locale: "en",
  };
  expect(
    await registry.request({ ...request, action: { id: "toggle" } }, context),
  ).toMatchObject({ data: { enabled: true } });
  available = false;
  expect(registry.list("project")).toEqual([]);
  await expect(registry.request(request, context)).rejects.toThrow(
    "unavailable",
  );
});

it("rejects modes without an admitted toggle action or outside the composer slot", () => {
  for (const override of [
    { actions: [] },
    { slot: "pal.ui.panel" as const },
    {
      composerMode: {
        title: "Review",
        alias: "invalid alias",
        action: "toggle",
      },
    },
  ]) {
    expect(() =>
      new UiRegistry(() => true).register(
        "example.review",
        {
          id: "example.review.mode",
          slot: "pal.conversation.before-composer",
          requiredPermissions: [],
          composerMode: { title: "Review", alias: "review", action: "toggle" },
          actions: ["toggle"],
          act: async () => {},
          render: async () => ({ title: "Review", children: [] }),
          ...override,
        },
        new AbortController().signal,
      ),
    ).toThrow();
  }
});
