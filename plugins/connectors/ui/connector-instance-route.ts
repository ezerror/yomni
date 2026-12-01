import type { ConnectorInstance } from "@yomni/contracts";
import { domainProjectId } from "@yomni/plugin-sdk/application-clients";

export function connectorInstanceRoute(page?: string, projectId?: string) {
  const prefix = "instance:";
  if (!page?.startsWith(prefix)) return undefined;
  const id = page.slice(prefix.length);
  return {
    id: /^[a-z0-9][a-z0-9._:-]{0,110}$/i.test(id) ? id : "",
    projectId: domainProjectId(projectId) ?? null,
  };
}

export function findConnectorSignInInstance(
  id: string,
  instances: readonly ConnectorInstance[],
) {
  return instances.find(
    (row) =>
      row.id === id &&
      row.connectionType === "mcp" &&
      row.enabled &&
      row.state !== "unavailable" &&
      row.authState !== undefined,
  );
}
