import { schedulingFixture } from "../tests/scheduling-fixture";
import { expect, it, vi } from "vitest";
import type { PluginContext, ToolContext } from "@yomni/contracts";
import { canViewWorkflowCanvas, WorkflowService } from "./service";
import type { FlowRecord } from "./store";

it("opens a saved canvas only from its conversation", async () => {
  const open = vi.fn(async () => {});
  const host = {
    storagePath: ".",
    panels: { open },
  } as unknown as PluginContext;
  const service = new WorkflowService(host, schedulingFixture(host));
  const flow = {
    id: "flow-1",
    projectId: "project-1",
    parentSessionId: "session-1",
    toolCallId: "call-1",
  } as FlowRecord;
  vi.spyOn(service.store, "flow").mockReturnValue(flow);
  const context = {
    projectId: "project-1",
    sessionId: "session-1",
    signal: new AbortController().signal,
  } as unknown as ToolContext;
  await service.act(
    { action: "openCanvas", value: JSON.stringify({ flowId: flow.id }) },
    context,
    flow.toolCallId,
  );
  expect(open).toHaveBeenCalledWith("yomni.workflow.canvas", flow.id, context);
  await expect(
    service.act(
      { action: "openCanvas", value: JSON.stringify({ flowId: flow.id }) },
      { ...context, sessionId: "session-2" },
      flow.toolCallId,
    ),
  ).rejects.toThrow("此工作流不属于当前会话");
  expect(open).toHaveBeenCalledTimes(1);
});

it("shows a saved canvas to its recorded node conversation only", () => {
  const flow = {
    projectId: "project-1",
    parentSessionId: "parent",
    nodes: {
      first: { status: "completed", sessionId: "child-1" },
    },
  } as unknown as FlowRecord;
  expect(
    canViewWorkflowCanvas(flow, {
      projectId: "project-1",
      sessionId: "parent",
    }),
  ).toBe(true);
  expect(
    canViewWorkflowCanvas(flow, {
      projectId: "project-1",
      sessionId: "child-1",
    }),
  ).toBe(true);
  expect(
    canViewWorkflowCanvas(flow, {
      projectId: "project-1",
      sessionId: "child-2",
    }),
  ).toBe(false);
  expect(
    canViewWorkflowCanvas(flow, {
      projectId: "project-2",
      sessionId: "child-1",
    }),
  ).toBe(false);
});
