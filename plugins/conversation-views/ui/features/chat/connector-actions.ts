import type { ComposerContextReference } from "@yomni/contracts";
import {
  CONNECTOR_MENTION,
  connectorResourceId,
  readConnectorResource,
} from "@yomni/contracts/connectors-entry";

export function connectorReference(
  instance: string,
  title: string,
): ComposerContextReference {
  return {
    providerId: CONNECTOR_MENTION,
    resourceId: connectorResourceId(instance),
    title,
  };
}

export function connectorTarget(ref: ComposerContextReference) {
  return ref.providerId === CONNECTOR_MENTION
    ? readConnectorResource(ref.resourceId)
    : undefined;
}
