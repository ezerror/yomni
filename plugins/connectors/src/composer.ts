import type { ComposerContribution } from "@yomni/contracts";
import {
  CONNECTOR_MENTION,
  canReferenceConnector,
  connectorResourceId,
  readConnectorResource,
} from "@yomni/contracts/connectors-entry";
import type { ConnectorsOwner } from "./owner";

/** Resolve only the selected scoped instance, without initiating a connection or tool call. */
export function connectorMentions(
  owner: Pick<ConnectorsOwner, "list">,
): ComposerContribution {
  const list = (context: {
    projectId?: string | undefined;
    sessionId?: string | undefined;
  }) =>
    owner.list({
      projectId: context.projectId ?? null,
      ...(context.sessionId ? { sessionId: context.sessionId } : {}),
    });
  return {
    id: CONNECTOR_MENTION,
    title: "Connectors",
    kind: "mentionProvider",
    requiredPermissions: ["yomni.connectors.read"],
    async search(request, context) {
      const query = request.query.trim().toLowerCase();
      const rows = await list(context);
      return {
        items: rows
          .filter(
            (row) =>
              canReferenceConnector(row) &&
              row.name.toLowerCase().includes(query),
          )
          .map((row) => ({
            id: connectorResourceId(row.id),
            title: row.name,
            description: "MCP",
          })),
      };
    },
    async resolve(request, context) {
      const ref = readConnectorResource(request.resourceId ?? "");
      const row =
        ref && (await list(context)).find((item) => item.id === ref.instance);
      const zh = request.locale.startsWith("zh");
      if (!ref || !row || !canReferenceConnector(row))
        throw new Error(
          zh
            ? "连接器不可用，请检查连接或移除标签。"
            : "Check the connection or remove the unavailable tag.",
        );
      return {
        text: "@" + row.name,
        truncated: false,
      };
    },
  };
}
