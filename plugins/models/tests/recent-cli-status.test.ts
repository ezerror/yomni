import type { AgentConnection, ConnectionInspection } from "@yomni/contracts";
import { expect, it } from "vitest";
import { recentlyInspected, rememberCliStatus } from "../ui/recent-cli-status";

it("reuses only the same current, non-actionable CLI observation for a quick return", () => {
  const client = {};
  const result: ConnectionInspection = {
    connected: true, models: [],
    account: { state: "connected", label: "", managed: true },
    status: { state: "ready", observedAt: 7, windows: [], resetCredits: { availableCount: 0 } },
  };
  const connection: AgentConnection = {
    id: "same", adapterId: "native", name: "cli", executable: "agent",
    enabled: true, authentication: "cli", models: [], updatedAt: "", inspection: result,
  };
  expect(recentlyInspected(client, connection, 8)).toBe(false);
  rememberCliStatus(client, connection, result);
  expect(recentlyInspected(client, connection, 8)).toBe(true);
  expect(recentlyInspected({}, connection, 8)).toBe(false);
  expect(recentlyInspected(client, connection, 60_007)).toBe(false);
  expect(recentlyInspected(client, { ...connection, executable: "new" }, 8)).toBe(false);
  expect(recentlyInspected(client, { ...connection, id: "new" }, 8)).toBe(false);
  result.status!.observedAt++;
  expect(recentlyInspected(client, connection, 8)).toBe(false);
  rememberCliStatus(client, connection, { ...result, resetOffer: { token: "opaque", retry: true } });
  expect(recentlyInspected(client, connection, 8)).toBe(false);
});
