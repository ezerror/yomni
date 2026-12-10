import { expect, it } from "vitest";
import { UiRegistry } from "../../../packages/plugin-host/src/ui-registry";
const context = {
  sessionId: "s",
  projectId: "p",
  runId: "ui",
  signal: new AbortController().signal,
};
it("panels are owner-scoped, capability routed and revoked on disable", async () => {
  let enabled = true;
  const registry = new UiRegistry(() => enabled);
  registry.register(
    "example",
    {
      id: "example.preview",
      slot: "yomni.ui.panel",
      accepts: "web",
      requiredPermissions: [],
      render: async (request) => ({
        title: "Preview",
        children: [{ type: "link", label: "Source", url: request.resource! }],
      }),
    },
    context.signal,
  );
  expect(registry.list("p")[0]).toMatchObject({
    accepts: "web",
    owner: "example",
  });
  const request = {
    id: "example.preview",
    sessionId: "s",
    locale: "en",
    resource: "https://example.com",
  };
  expect((await registry.request(request, context)).children).toHaveLength(1);
  await expect(
    registry.request({ ...request, resource: "javascript:alert(1)" }, context),
  ).rejects.toThrow();
  await expect(
    registry.request({ ...request, resource: "file:///secret" }, context),
  ).rejects.toThrow();
  enabled = false;
  expect(registry.list("p")).toHaveLength(0);
  await expect(registry.request(request, context)).rejects.toThrow(
    "unavailable",
  );
});
it("exposes file-capable panels for renderer routing", () => {
  const registry = new UiRegistry(() => true);
  registry.register(
    "example.files",
    {
      id: "example.files.panel",
      slot: "yomni.ui.panel",
      accepts: "file",
      requiredPermissions: [],
      render: async () => ({ title: "File", children: [] }),
    },
    context.signal,
  );
  expect(registry.list("p")[0]).toMatchObject({
    accepts: "file",
    owner: "example.files",
  });
});
it("registers a panel that declares the history launcher icon", () => {
  const registry = new UiRegistry(() => true);
  registry.register(
    "example.history",
    {
      id: "example.history.panel",
      slot: "yomni.ui.panel",
      launcher: { title: "History", icon: "history", defaultRegion: "right" },
      requiredPermissions: [],
      render: async () => ({ title: "History", children: [] }),
    },
    context.signal,
  );
  expect(registry.list("p")[0]?.launcher).toMatchObject({
    title: "History",
    icon: "history",
  });
});
it("a broken panel cannot unregister or poison other contributions", async () => {
  const registry = new UiRegistry(() => true);
  registry.register(
    "bad",
    {
      id: "bad.panel",
      slot: "yomni.ui.panel",
      requiredPermissions: [],
      render: async () => {
        throw new Error("broken");
      },
    },
    context.signal,
  );
  registry.register(
    "good",
    {
      id: "good.panel",
      slot: "yomni.ui.panel",
      requiredPermissions: [],
      render: async () => ({ title: "OK", children: [] }),
    },
    context.signal,
  );
  await expect(
    registry.request(
      { id: "bad.panel", sessionId: "s", locale: "en" },
      context,
    ),
  ).rejects.toThrow("broken");
  expect(
    (
      await registry.request(
        { id: "good.panel", sessionId: "s", locale: "en" },
        context,
      )
    ).title,
  ).toBe("OK");
});
