import { expect, test } from "vitest";
import { UiRegistry } from "../../../packages/plugin-host/src/ui-registry";

test("portable tables validate dimensions and retain plain text", async () => {
  const registry = new UiRegistry(() => true);
  let rows = [["<script>not HTML</script>"]];
  const context = {
    projectId: "p",
    sessionId: "s",
    runId: "r",
    signal: new AbortController().signal,
  };
  registry.register(
    "example.table",
    {
      id: "example.table.panel",
      slot: "pal.ui.panel",
      requiredPermissions: [],
      render: async () => ({
        title: "Data",
        children: [{ type: "table", columns: ["Name"], rows }],
      }),
    },
    context.signal,
  );
  const request = { id: "example.table.panel", sessionId: "s", locale: "en" };
  expect((await registry.request(request, context)).children[0]).toMatchObject({
    rows,
  });
  rows = [["one", "extra"]];
  await expect(registry.request(request, context)).rejects.toThrow();
  rows = Array.from({ length: 51 }, () => ["one"]);
  await expect(registry.request(request, context)).rejects.toThrow();
});
