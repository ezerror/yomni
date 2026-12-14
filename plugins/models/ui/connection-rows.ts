import type {
  AgentConnection,
  ModelProfile,
  VendorAccount,
} from "@yomni/contracts";
export const sourceOrder = [
  "api",
  "account",
  "subscription",
  "cli",
  "local",
] as const;

export type ConnectionRow = {
  key: string;
  name: string;
  brand: string;
  category: (typeof sourceOrder)[number];
  enabled: boolean;
  count: number;
  purpose: "chat" | "embedding";
} & (
  | { kind: "api"; profile: ModelProfile }
  | { kind: "cli"; connection: AgentConnection }
  | { kind: "account"; account: VendorAccount }
  | { kind: "local" }
);
export type EditableConnectionRow = Exclude<ConnectionRow, { kind: "local" }>;

export function connectionState(row: ConnectionRow) {
  if (!row.enabled) return "disabled";
  if (row.kind === "account") {
    const { connected, status } = row.account;
    return connected &&
      status?.state !== "signed-out" &&
      status?.error !== "auth"
      ? "connected"
      : "signed-out";
  }
  if (row.kind === "cli")
    return !row.connection.inspection
      ? "unchecked"
      : row.connection.inspection.account.state === "connected"
        ? "connected"
        : "signed-out";
  return "configured";
}
