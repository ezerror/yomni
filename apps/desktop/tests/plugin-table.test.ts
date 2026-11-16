import { expect, test } from "vitest";
import { UiRegistry } from "../../../packages/plugin-host/src/ui-registry";

test("portable tables validate dimensions and retain plain text", async () => {
  const registry = new UiRegistry(() => true);
  let rows = [["<script>not HTML</script>"]];
  let columns = ["Name"];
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
      slot: "yomni.ui.panel",
      requiredPermissions: [],
      render: async () => ({
        title: "Data",
        children: [{ type: "table", columns, rows }],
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
  columns = Array.from({ length: 25 }, (_, index) => `Column ${index}`);
  rows = Array.from({ length: 75 }, () => columns.map(() => "plain text"));
  expect((await registry.request(request, context)).children[0]).toMatchObject({
    columns,
    rows,
  });
});
