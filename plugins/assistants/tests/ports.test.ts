import { expect, it, vi } from "vitest";
import type { PluginContext, SessionId } from "@anypal/contracts";
import { createAssistantPorts } from "../src/ports";

it("uses the workflow catalog and a registered directory without inventing a project or resource ID", async () => {
  const signal = new AbortController().signal;
  const id = "00000000-0000-4000-8000-000000000001" as SessionId;
  const binding = {
    resourceId: "opaque-resource",
    path: "/ordinary-directory",
  };
  const row = { id, workspaceBinding: binding };
  const projects = vi.fn();
  const query = vi.fn(async (method: string) =>
    method === "catalog" ? [row] : row,
  );
  const write = vi.fn(async () => row);
  const resources = vi.fn(async () => ({
    id: binding.resourceId,
    path: binding.path,
  }));
  const ports = createAssistantPorts({
    signal,
    services: {
      projects: { call: projects },
      workflowQuery: { call: query },
      workflowWrite: { call: write },
      workspaceResources: { call: resources },
    },
  } as unknown as PluginContext);
  expect(await ports.resources.register(binding.path, "Assistant")).toEqual(
    binding,
  );
  expect(resources).toHaveBeenCalledWith(
    "register",
    { path: binding.path, label: "Assistant" },
    { signal },
  );
  expect(await ports.conversations.create(undefined, binding)).toBe(row);
  expect(write.mock.calls).toEqual([
    ["create", { args: [undefined, { hidden: true }] }, { signal }],
    ["setWorkspaceBinding", { args: [id, undefined, binding] }, { signal }],
  ]);
  expect(await ports.conversations.list()).toEqual([row]);
  expect(query).toHaveBeenCalledExactlyOnceWith(
    "catalog",
    { args: [] },
    { signal },
  );
  expect(projects).not.toHaveBeenCalled();
  await ports.conversations.bind(id, "real-project", binding);
  expect(write).toHaveBeenLastCalledWith(
    "setWorkspaceBinding",
    { args: [id, "real-project", binding] },
    { signal, projectId: "real-project" },
  );
});
