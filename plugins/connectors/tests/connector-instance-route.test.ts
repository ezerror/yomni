import { expect, it } from "vitest";
import type { ConnectorInstance } from "@yomni/contracts";
import {
  connectorInstanceRoute,
  findConnectorSignInInstance,
} from "../ui/connector-instance-route";

const connection: ConnectorInstance = {
  id: "connection-a",
  name: "Shared connector label",
  description: "",
  source: { kind: "custom" },
  connectionType: "mcp",
  enabled: true,
  state: "disconnected",
  authState: "signed-out",
  tools: [],
  configuredFields: [],
  fieldValues: {},
  removable: true,
};

it("accepts an instance route and rejects malformed or external targets", () => {
  expect(connectorInstanceRoute("instance:connection-a", "project-a")).toEqual({
    id: "connection-a",
    projectId: "project-a",
  });
  expect(connectorInstanceRoute("instance:connection-a", "independent")).toEqual({
    id: "connection-a",
    projectId: null,
  });
  expect(connectorInstanceRoute("instance:connection-a")?.projectId).toBeNull();
  expect(connectorInstanceRoute("instance:https://example.invalid")?.id).toBe("");
  expect(connectorInstanceRoute("instance:")?.id).toBe("");
  expect(connectorInstanceRoute("other:connection-a")).toBeUndefined();
});

it("admits only the specific enabled OAuth connector in the scoped directory", () => {
  const other = { ...connection, id: "connection-b" };
  expect(findConnectorSignInInstance(connection.id, [other, connection])).toBe(connection);
  expect(findConnectorSignInInstance(connection.id, [other])).toBeUndefined();
  expect(findConnectorSignInInstance(connection.id, [{ ...connection, enabled: false }])).toBeUndefined();
  expect(findConnectorSignInInstance(connection.id, [{ ...connection, state: "unavailable" }])).toBeUndefined();
  expect(findConnectorSignInInstance(connection.id, [{ ...connection, connectionType: "native" }])).toBeUndefined();
  const { authState: _authState, ...withoutOAuth } = connection;
  expect(findConnectorSignInInstance(connection.id, [withoutOAuth])).toBeUndefined();
});
