import type {
  AgentConnection,
  AgentLaunchCatalogItem,
} from "@yomni/contracts/model-cli";
import { ChevronDown, ChevronRight } from "@yomni/ui/icons";
import { Menu } from "@yomni/ui/menu";
import { Button } from "@yomni/ui/primitives";
import { Tooltip } from "@yomni/ui/tooltip";
import type { AgentLaunchCopy } from "./agent-launch-copy";

export function matchesEngine(
  agent: AgentLaunchCatalogItem,
  connection: AgentConnection,
) {
  return agent.id.startsWith("connection:")
    ? agent.id === `connection:${connection.id}`
    : agent.adapterId === connection.adapterId;
}

function connectionSummary(connection: AgentConnection, copy: AgentLaunchCopy) {
  if (!connection.enabled) return copy("disabled");
  const account = connection.inspection?.account;
  if (account?.state === "sign-in-required") return copy("signIn");
  // A subscription and its native CLI route share the same model selection.
  const count = new Set(connection.models).size;
  if (!count) return copy("configureModels");
  const models =
    count === 1 ? copy("model") : copy("models", { count: String(count) });
  return account?.subscription ? `${copy("subscription")} · ${models}` : models;
}

export function AgentLaunchModels({
  agent,
  connections,
  busy,
  copy,
  onOpen,
}: {
  agent: AgentLaunchCatalogItem;
  connections: readonly AgentConnection[];
  busy: boolean;
  copy: AgentLaunchCopy;
  onOpen(connection: AgentConnection | undefined): void;
}) {
  const label = copy("manageModels", { name: agent.name });
  if (connections.length > 1) {
    return (
      <Menu
        className="agent-launch-models"
        size="compact"
        label={label}
        disabled={busy}
        triggerContent={
          <>
            {copy("connections", { count: String(connections.length) })}
            <ChevronDown size={13} />
          </>
        }
        items={connections.map((connection) => {
          const account = connection.inspection?.account.label;
          return {
            label: connection.name,
            description: [
              account && account !== connection.name ? account : null,
              connectionSummary(connection, copy),
            ]
              .filter(Boolean)
              .join(" · "),
            onSelect: () => onOpen(connection),
          };
        })}
      />
    );
  }
  const connection = connections[0];
  return (
    <Tooltip content={label}>
      <Button
        className="agent-launch-models"
        size="small"
        variant="quiet"
        disabled={busy}
        onClick={() => onOpen(connection)}
      >
        {connection
          ? connectionSummary(connection, copy)
          : copy("configureModels")}
        <ChevronRight size={13} />
      </Button>
    </Tooltip>
  );
}
