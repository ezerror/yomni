import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type {
  AutomationOverviewEntry,
  PluginManifest,
  ServiceCallContext,
  ServiceCallScope,
  ServiceHandle,
} from "@yomni/contracts";
import { workflowAutomationOverviewService } from "./automation-overview";
import { WorkflowService } from "./service";

const roots: { path: string; service: WorkflowService }[] = [];
afterEach(async () => {
  for (const { path, service } of roots.splice(0)) {
    await service.events.close();
    const child = relative(tmpdir(), path);
    if (isAbsolute(child) || !child.startsWith("yomni-workflow-overview-"))
      throw new Error("Unexpected workflow overview fixture");
    await rm(path, { recursive: true, force: true });
  }
});

const manualTimestamp = "2026-12-03T00:00:00.000Z";
async function fixture() {
  const signal = new AbortController().signal;
  const path = await mkdtemp(join(tmpdir(), "yomni-workflow-overview-"));
  const connectorRead = vi.fn(
    async (method: string, _input: unknown, scope?: ServiceCallScope) => {
      if (method !== "sources" || !scope?.projectId)
        throw new Error("Unexpected connector call");
      return [{ id: "internal-connector-id", name: "Team inbox" }];
    },
  );
  const connectorEvents: ServiceHandle = {
    apiVersion: 1,
    call: connectorRead,
    async *stream() {},
    async *subscribe() {},
  };
  const service = new WorkflowService(
    {
      pluginId: "yomni.workflow",
      storagePath: path,
      signal,
      services: { connectorEvents },
    } as unknown as ConstructorParameters<typeof WorkflowService>[0],
    {},
  );
  await service.initialize();
  roots.push({ path, service });

  const create = async (
    projectId: string,
    workflowId: string,
    title: string,
    connectorId = "internal-connector-id",
  ) => {
    await service.store.saveWorkflow({
      id: workflowId,
      projectId,
      title,
      graph: { title, nodes: [], edges: [] },
      selection: {
        profileId: "profile",
        model: "model",
        reasoningEffort: "medium",
      },
      lastRunAt: manualTimestamp,
      lastError: "PRIVATE_MANUAL_ERROR",
      createdAt: manualTimestamp,
      updatedAt: manualTimestamp,
    });
    return service.events.inbox.configure({
      projectId,
      workflowId,
      connectorId,
      name: "ticket.changed",
      arguments: { folder: "PRIVATE_EVENT_ARGUMENTS" },
    });
  };
  const context: ServiceCallContext = {
    projectId: "project",
    caller: "example.overview",
    depth: 1,
    signal,
    callerAuthority: {
      pluginId: "example.overview",
      grantedPermissions: ["yomni.workflow.automations.read"],
      manifest: {} as PluginManifest,
      signal,
      readOnly: true,
      available: () => true,
    },
  };
  const method = workflowAutomationOverviewService(service).methods.list!;
  const list = async (
    scope = context,
    input: unknown = {},
  ): Promise<readonly AutomationOverviewEntry[]> =>
    (await method.call(input, scope)) as readonly AutomationOverviewEntry[];
  return { service, create, connectorRead, context, list };
}

const event = {
  eventId: "event",
  name: "ticket.changed",
  timestamp: "2026-12-01T00:00:00.000Z",
  cursor: "PRIVATE_CURSOR",
  data: { secret: "PRIVATE_EVENT_PAYLOAD" },
};

it("returns only its project's event results and the existing workflow management target", async () => {
  const f = await fixture();
  const local = await f.create("project", "flow", "Triage tickets");
  await f.create("another-project", "foreign", "Private workflow");
  await f.service.events.inbox.receive(
    local.id,
    local.projectId,
    local.connectorId,
    event,
  );
  const receipt = await f.service.events.inbox.claim(local.id);
  await f.service.events.inbox.finish(
    local.id,
    event.eventId,
    "completed",
    "event-run-id",
  );
  const result = await f.list();
  expect(result).toEqual([
    {
      id: local.id,
      title: "Triage tickets",
      projectId: "project",
      trigger: {
        kind: "mcp-event",
        event: "ticket.changed",
        source: "Team inbox",
      },
      target: { kind: "workflow-run" },
      latest: { status: "succeeded", at: receipt!.receivedAt },
      next: { kind: "on-event" },
      state: "active",
      manage: {
        owner: "yomni.workflow",
        workbenchId: "yomni.workflow.workbench",
        resource: "flow",
      },
    },
  ]);
  expect(JSON.stringify(result)).not.toMatch(
    /PRIVATE_|event-run-id|internal-connector-id/,
  );
  expect(f.connectorRead).toHaveBeenCalledExactlyOnceWith(
    "sources",
    {},
    expect.objectContaining({ projectId: "project" }),
  );
});

it("shows paused and unavailable triggers with their true next-execution conditions", async () => {
  const f = await fixture();
  const prior = await f.create("project", "flow", "Work to do");
  await f.service.events.inbox.receive(
    prior.id,
    prior.projectId,
    prior.connectorId,
    event,
  );
  await f.service.events.inbox.claim(prior.id);
  await f.service.events.inbox.finish(prior.id, event.eventId, "failed");

  const current = await f.create(
    "project",
    "flow",
    "Work to do",
    "missing-source",
  );
  await f.service.events.inbox.checkpoint(current.id, "unavailable");
  expect((await f.list())[0]).toMatchObject({
    id: current.id,
    state: "unavailable",
    next: { kind: "none" },
    trigger: { kind: "mcp-event", event: "ticket.changed" },
  });
  expect((await f.list())[0]).not.toHaveProperty("latest");
  expect((await f.list())[0]?.trigger).not.toHaveProperty("source");
  await f.service.events.inbox.setPaused("project", "flow", true);
  expect((await f.list())[0]).toMatchObject({
    state: "paused",
    next: { kind: "none" },
  });
});

it("never widens an existing session scope or trusts a project supplied in the body", async () => {
  const f = await fixture();
  await f.create("project", "flow", "Visible to the project");
  const { projectId: _projectId, ...unbound } = f.context;
  await expect(f.list(unbound)).resolves.toEqual([]);
  await expect(f.list({ ...f.context, sessionId: "session" })).resolves.toEqual(
    [],
  );
  await expect(
    f.list(f.context, { projectId: "another-project" }),
  ).rejects.toThrow("bound project");
  await expect(
    f.list({
      ...f.context,
      callerAuthority: {
        ...f.context.callerAuthority!,
        grantedPermissions: [],
      },
    }),
  ).rejects.toMatchObject({ code: "PERMISSION" });
  expect(f.connectorRead).not.toHaveBeenCalled();
});
