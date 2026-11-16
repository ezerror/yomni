import { expect, test } from "vitest";
import { UiRegistry } from "../../../packages/plugin-host/src/ui-registry";

test("plugin document accepts a large merge preview without an implicit UI character limit", async () => {
  const controller = new AbortController();
  const context = {
    sessionId: "one",
    projectId: "project",
    runId: "preview",
    signal: controller.signal,
  };
  const registry = new UiRegistry(() => true);
  let content = "x".repeat(29_000);
  registry.register(
    "example.preview",
    {
      id: "example.preview.workbench",
      slot: "yomni.ui.workbench",
      requiredPermissions: [],
      workbench: { title: "Preview" },
      render: async () => ({
        title: "Preview",
        children: [{ type: "document", label: "Changes", text: content }],
      }),
    },
    controller.signal,
  );
  const request = {
    id: "example.preview.workbench",
    sessionId: "one",
    locale: "en",
  };
  expect((await registry.request(request, context)).children[0]).toMatchObject({
    type: "document",
    text: content,
  });
  content = "x".repeat(32_001);
  expect((await registry.request(request, context)).children[0]).toMatchObject({
    type: "document",
    text: content,
  });
});
