import type { AgentConnection } from "@yomni/contracts";
import type { VendorAccountProvider } from "@yomni/contracts/model-accounts";

export function selectQuotaAccount(
  providers: readonly VendorAccountProvider[],
  selectedAccountId?: string,
) {
  const accounts = providers
    .filter(({ id }) => id === "openai-codex" || id === "openai")
    .flatMap(({ accounts }) => accounts);
  const selected = accounts.find(({ id }) => id === selectedAccountId);
  if (selected) return selected;

  const connected = accounts.filter(
    (account) => account.enabled && account.connected,
  );
  return connected.length === 1 ? connected[0] : undefined;
}

export function selectCodexQuotaConnection(
  connections: readonly AgentConnection[],
) {
  const connected = connections.filter(
    (connection) =>
      connection.adapterId === "codex" &&
      connection.enabled &&
      connection.inspection?.connected &&
      connection.inspection.account.state === "connected",
  );
  return connected.length === 1 ? connected[0] : undefined;
}
