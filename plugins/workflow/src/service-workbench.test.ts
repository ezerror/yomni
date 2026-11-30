import { taskFixture } from "../tests/task-fixture";
import { schedulingFixture } from "../tests/scheduling-fixture";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type {
  ModelSelection,
  PluginContext,
  ToolContext,
} from "@yomni/contracts";
import { WorkflowService } from "./service";
import { WorkflowStore } from "./store";
import type { ServiceHandle } from "@yomni/contracts/plugin";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});
const selection: ModelSelection = {
  profileId: "profile",
  model: "model",
  reasoningEffort: "medium",
};
const graph = (prompt: string) => ({
  title: "Review",
  nodes: [
    {
      id: "manual",
      label: "Manual trigger",
      kind: "trigger",
      trigger: { type: "manual" },
    },
    { id: "review", label: "Review", prompt },
  ],
  edges: [{ source: "manual", target: "review" }],
});
async function fixture(legacy?: string, connectorEvents?: ServiceHandle) {
  const directory = await mkdtemp(join(tmpdir(), "yomni-workflow-"));
  directories.push(directory);
  if (legacy !== undefined)
    await writeFile(join(directory, "workflows.json"), legacy);
  const background: ((signal: AbortSignal) => Promise<void>)[] = [];
  const signal = new AbortController().signal;
  const host = {
    storagePath: directory,
    signal,
    ...(connectorEvents ? { services: { connectorEvents } } : {}),
    scheduling: {
      options: async () => ({
        conversations: [],
        models: [
          {
            profileId: "profile",
            name: "Profile",
            models: ["model"],
            efforts: { model: ["medium"] },
            defaultEfforts: { model: "medium" },
          },
        ],
      }),
      target: async (
        projectId: string,
        sessionId: string,
        selected: ModelSelection,
      ) => ({ projectId, sessionId, selection: selected }),
    },
    tasks: taskFixture(background),
    invalidateUi() {},
  } as unknown as PluginContext;
  const context = {
    projectId: "project",
    sessionId: "",
    signal,
  } as ToolContext;
  const service = new WorkflowService(host, schedulingFixture(host));
  await service.initialize();
  const act = (action: string, value: Record<string, unknown>) =>
    service.act(
      { action, value: JSON.stringify(value) },
      context,
      undefined,
      true,
    );
  const input = (prompt: string) => ({
    title: "Review",
    graph: graph(prompt),
    selection,
  });
  return { service, act, input, background, directory, signal };
}

it("runs distinct connector events through the saved workflow after a busy manual run", async () => {
  const seenScopes: string[] = [];
  const connector: ServiceHandle = {
    apiVersion: 1,
    async *stream() {},
    async call(method, input, scope) {
      if (scope?.projectId) seenScopes.push(scope.projectId);
      if (method === "sources") return [{ id: "connector", name: "Fixture" }];
      if (method === "validate") return;
      if (method !== "stream")
        throw new Error("Unexpected connector operation");
      const controller = new AbortController();
      const signal = AbortSignal.any([
        controller.signal,
        (input as { lifetime: AbortSignal }).lifetime,
      ]);
      return {
        signal,
        close: () => controller.abort(),
        frames: (async function* () {
          yield {
            kind: "active",
            cursor: "initial",
            heartbeatMs: 30000,
            truncated: false,
          };
          for (const eventId of ["first", "first", "second"])
            yield {
              kind: "event",
              event: {
                eventId,
                name: "change",
                timestamp: "2026-11-30T00:00:00Z",
                cursor: eventId,
                data: { title: eventId },
              },
            };
          if (!signal.aborted)
            await new Promise<void>((resolve) =>
              signal.addEventListener("abort", () => resolve(), { once: true }),
            );
        })(),
      };
    },
    async *subscribe() {},
  };
  const { service, act, input, background, signal } = await fixture(
    undefined,
    connector,
  );
  try {
    const { id } = (await act(
      "createWorkflow",
      input("Existing workflow"),
    )) as { id: string };
    const calls: string[] = [];
    vi.spyOn(service.runner, "run").mockImplementation(async (flowId) => {
      calls.push(service.store.flow(flowId)?.eventInput?.eventId ?? "manual");
      return { success: true, flowId, summary: [] };
    });
    await act("runWorkflow", { workflowId: id });
    await act("eventConfigure", {
      workflowId: id,
      connectorId: "connector",
      name: "change",
      arguments: {},
    });
    await expect
      .poll(() => service.events.inbox.receipts("project", id).length)
      .toBe(2);
    expect(calls).toEqual([]);
    await background[0]!(signal);
    await expect
      .poll(() =>
        service.events.inbox
          .receipts("project", id)
          .map((receipt) => receipt.status),
      )
      .toEqual(["completed", "completed"]);
    expect(calls).toEqual(["manual", "first", "second"]);
    expect(seenScopes.every((scope) => scope === "project")).toBe(true);
    expect(
      service.store
        .flows("project")
        .filter((flow) => flow.eventInput)
        .map((flow) => flow.eventInput?.data),
    ).toEqual([{ title: "first" }, { title: "second" }]);
  } finally {
    await service.events.close();
  }
});

it("serializes reusable definition changes and gives each manual execution a graph snapshot", async () => {
  const { service, act, input, background, signal } = await fixture();
  const { id } = (await act("createWorkflow", input("First instructions"))) as {
    id: string;
  };
  vi.spyOn(service.runner, "run").mockResolvedValue({
    success: true,
    flowId: "run",
    summary: [],
  });
  await Promise.all([
    act("runWorkflow", { workflowId: id }),
    act("updateWorkflow", {
      ...input("Revised instructions"),
      workflowId: id,
      title: "Updated review",
    }),
    act("runWorkflow", { workflowId: id }),
  ]);
  const flows = service.store.flows("project");
  expect(flows).toHaveLength(2);
  expect(flows[0]!.id).not.toBe(flows[1]!.id);
  expect(
    flows.map(
      (flow) => flow.graph.nodes.find((node) => node.id === "review")?.prompt,
    ),
  ).toEqual(["First instructions", "Revised instructions"]);
  expect(flows.every((flow) => flow.taskId === id)).toBe(true);
  expect(service.store.workflow(id)).toMatchObject({
    title: "Updated review",
    runCount: 2,
    lastFlowId: flows[1]!.id,
  });
  await Promise.all(background.map((operation) => operation(signal)));
  expect(service.store.workflow(id)).toMatchObject({
    title: "Updated review",
    runCount: 2,
  });
});

it("does not resurrect a removed workflow when a queued edit or running execution completes", async () => {
  const { service, act, input, background, signal } = await fixture();
  const { id } = (await act("createWorkflow", input("Review"))) as {
    id: string;
  };
  vi.spyOn(service.runner, "run").mockResolvedValue({
    success: true,
    flowId: "run",
    summary: [],
  });
  await act("runWorkflow", { workflowId: id });
  const changes = await Promise.allSettled([
    act("removeWorkflow", { workflowId: id }),
    act("updateWorkflow", { ...input("Updated"), workflowId: id }),
  ]);
  expect(changes.map((change) => change.status)).toEqual([
    "fulfilled",
    "rejected",
  ]);
  await background[0]!(signal);
  expect(service.store.workflow(id)).toBeUndefined();
  expect(service.store.flows("project")).toHaveLength(1);
});

it("rejects an invalid database without rewriting its contents", async () => {
  const { directory } = await fixture();
  const path = join(directory, "workflow-workbench.json");
  const original = '{"version":1,"flows":[],"workflows":"invalid","modes":{}}';
  await writeFile(path, original);
  await expect(new WorkflowStore(directory).load()).rejects.toThrow(
    "Invalid workflow database",
  );
  expect(await readFile(path, "utf8")).toBe(original);
});

it("starts a new workbench beside the old workflow database without changing or importing it", async () => {
  const legacy = JSON.stringify({
    version: 1,
    flows: [{ id: "legacy-run" }],
    tasks: [],
    modes: { legacy: true },
  });
  const { directory, service, act, input } = await fixture(legacy);
  expect(service.store.allFlows()).toEqual([]);
  expect(service.store.workflows()).toEqual([]);
  const { id } = (await act("createWorkflow", input("New workbench"))) as {
    id: string;
  };
  const reopened = new WorkflowStore(directory);
  await reopened.load();
  expect(reopened.workflow(id)?.title).toBe("Review");
  expect(reopened.allFlows()).toEqual([]);
  expect(await readFile(join(directory, "workflows.json"), "utf8")).toBe(
    legacy,
  );
  expect(
    JSON.parse(
      await readFile(join(directory, "workflow-workbench.json"), "utf8"),
    ).workflows,
  ).toHaveLength(1);
});
