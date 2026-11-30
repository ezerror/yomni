import { expect, it } from "vitest";
import type {
  PluginContributions,
  PluginUiRenderer,
  ToolContext,
} from "@yomni/contracts";
import {
  builtSource,
  runOwnerFixture,
} from "../../../tools/test-fixtures/run-owner-vitest";

async function consumer(name: string) {
  const original = await builtSource(name);
  let contributions: PluginContributions | undefined;
  const source = {
    ...original,
    load: async () => {
      const module = await original.load();
      return {
        ...module,
        activate: async (host: Parameters<typeof module.activate>[0]) => {
          contributions = (await module.activate(host)) ?? {};
          return contributions;
        },
      };
    },
  };
  return {
    source,
    ui: (id: string): PluginUiRenderer => {
      const renderer = contributions?.renderers?.find((item) => item.id === id);
      if (!renderer) throw new Error(`Expected an activated renderer: ${id}`);
      return renderer;
    },
  };
}

it("creates and dispatches a scheduler task through ordinary Run services with no project or injected scheduling capability", async () => {
  const scheduler = await consumer("scheduler");
  const h = await runOwnerFixture({ sources: [scheduler.source] });
  const ui = scheduler.ui("yomni.scheduler.workbench");
  const context: ToolContext = {
    sessionId: "",
    runId: "scheduler-ui",
    signal: h.consumer.signal,
  };
  await ui.act!(
    {
      id: "create",
      value: JSON.stringify({
        title: "Scheduled note",
        prompt: "Complete the note",
        immediate: true,
        selection: h.selection,
      }),
    },
    context,
    { id: ui.id, sessionId: "", locale: "en" },
  );
  await expect
    .poll(async () => (await h.workflow.catalog()).length, { timeout: 5000 })
    .toBe(1);
  await expect
    .poll(async () => (await h.workflow.catalog())[0]?.run?.status, {
      timeout: 5000,
    })
    .toBe("completed");
  const record = (await h.workflow.catalog())[0]!;
  expect(record.projectId).toBeUndefined();
  expect((await h.workflow.get(record.id))?.scheduledSource?.owner).toBe(
    "yomni.scheduler",
  );
});

it("runs a reusable workflow through the public scheduling service and preserves its workspace resource without a project", async () => {
  const workflow = await consumer("workflow");
  const h = await runOwnerFixture({ sources: [workflow.source] });
  const resource = await h.resources.allocate();
  const ui = workflow.ui("yomni.workflow.workbench");
  const context: ToolContext = {
    sessionId: "",
    runId: "workflow-ui",
    signal: h.consumer.signal,
  };
  const request = { id: ui.id, sessionId: "", locale: "en" };
  await ui.act!(
    {
      id: "createWorkflow",
      value: JSON.stringify({
        title: "Check",
        workspaceResource: resource.id,
        selection: h.selection,
        graph: {
          title: "Check",
          nodes: [
            {
              id: "manual",
              kind: "trigger",
              label: "Manual",
              trigger: { type: "manual" },
            },
            { id: "check", label: "Check", prompt: "Complete the check" },
          ],
          edges: [{ source: "manual", target: "check" }],
        },
      }),
    },
    context,
    request,
  );
  const view = await ui.render(request, context);
  const created = (view.data as { workflows: { id: string }[] }).workflows[0]!;
  await ui.act!(
    { id: "runWorkflow", value: JSON.stringify({ workflowId: created.id }) },
    context,
    request,
  );
  await expect
    .poll(async () => (await h.workflow.catalog()).length, { timeout: 5000 })
    .toBe(1);
  await expect
    .poll(async () => (await h.workflow.catalog())[0]?.run?.status, {
      timeout: 5000,
    })
    .toBe("completed");
  const record = await h.workflow.get((await h.workflow.catalog())[0]!.id);
  expect(record?.projectId).toBeUndefined();
  expect(record?.workspaceBinding?.resourceId).toBe(resource.id);
  expect(record?.scheduledSource?.owner).toBe("yomni.workflow");
});
