import { expect, it, vi } from "vitest";
import type { PluginContext, SessionId } from "@anypal/contracts";
import { createAssistantPorts } from "../src/ports";
it("uses only declared public services for project discovery and atomic ordinary directory chat creation", async () => {
  const signal = new AbortController().signal;
  const id = "00000000-0000-4000-8000-000000000001" as SessionId;
  const binding = { resourceId: "owned-resource", path: "/ordinary-directory" };
  const row = { id, projectId: "independent", workspaceBinding: binding };
  const projects = vi.fn(async (method: string) =>
    method === "list"
      ? { items: [{ id: "project" }], activeId: "project" }
      : { id: "independent" },
  );
  const conversations = vi.fn(async (method: string) =>
    method === "get" ? row : [row],
  );
  const operations = vi.fn(async () => row);
  const workspaces = vi.fn(async () => ({ sessionId: id }));
  const host = {
    signal,
    services: {
      projects: { call: projects },
      conversations: { call: conversations },
      conversationOperations: { call: operations },
      workspaceBindings: { call: workspaces },
    },
  } as unknown as PluginContext;
  const ports = createAssistantPorts(host, () => undefined as never);
  await ports.projects.get("independent");
  expect(await ports.conversations.create("independent", binding)).toBe(row);
  expect(workspaces).toHaveBeenCalledWith(
    "createConversation",
    { projectId: "independent", resource: binding },
    { projectId: "independent", signal },
  );
  await ports.conversations.list();
  expect(conversations).toHaveBeenCalledWith(
    "list",
    { projectId: "project" },
    { projectId: "project", signal },
  );
  expect(conversations).toHaveBeenCalledWith(
    "list",
    { projectId: "independent" },
    { projectId: "independent", signal },
  );
  await ports.conversations.update(id, { hidden: true });
  expect(operations).toHaveBeenCalledWith(
    "update",
    { id, patch: { hidden: true } },
    { signal },
  );
  await ports.conversations.bind(id, "independent", binding);
  expect(workspaces).toHaveBeenCalledWith(
    "bind",
    { projectId: "independent", sessionId: id, resource: binding },
    { signal, projectId: "independent" },
  );
});
