import { expect, it } from "vitest";
import type { ConnectorInstance } from "@anypal/contracts";
import { connectorInstanceLabels } from "../src/frontend/features/settings/connectors/instance-names";
it("distinguishes duplicate account labels while leaving configured names unchanged", () => {
  const rows = [
    { id: "a", name: "Notion" },
    { id: "b", name: "Notion" },
    { id: "c", name: "Notion (3)" },
  ] as ConnectorInstance[];
  expect(new Set(connectorInstanceLabels(rows, true).values()).size).toBe(3);
  expect([...connectorInstanceLabels(rows, false).values()]).toEqual([
    "Notion · Connection 1",
    "Notion · Connection 2",
    "Notion (3)",
  ]);
  expect(rows.map((x) => x.name)).toEqual(["Notion", "Notion", "Notion (3)"]);
});
