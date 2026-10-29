import manifest from "../pal-manifest.json";
import { definePlugin, declaredTool, type PluginModule } from "@anypal/plugin-sdk";
import type { PluginUiContribution, ToolContext } from "@anypal/contracts";
import { canViewWorkflowCanvas, WorkflowService } from "./service";
import { WORKFLOW_MODE_GUIDANCE } from "./mode-guidance";
import { StreamingWorkflowPreview } from "./stream-preview";

let service: WorkflowService | undefined;
const streamingPreview = new StreamingWorkflowPreview();
const tool = (id: string) => declaredTool(manifest, id);
const permissions = ["pal.storage.read", "pal.storage.write"] as const;

export const activate: PluginModule["activate"] = async (host) => {
  service = new WorkflowService(host);
  await service.initialize();
  const current = service;
  const action = (
    input: unknown,
    context: ToolContext,
    toolCallId?: string,
  ) => {
    const value = input as { action?: unknown; value?: unknown };
    if (
      typeof value.action !== "string" ||
      (value.value !== undefined && typeof value.value !== "string")
    )
      throw new Error("工作流操作无效。");
    return current.act(
      {
        action: value.action,
        ...(typeof value.value === "string" ? { value: value.value } : {}),
      },
      context,
      toolCallId,
    );
  };
  const ui: PluginUiContribution[] = [
    {
      id: "pal.workflow.toggle",
      slot: "pal.conversation.before-composer",
      scope: "project",
      composerMode: {
        title: "工作流",
        description: "生成可编辑的并行任务画布",
        alias: "workflow",
        action: "toggleMode",
      },
      requiredPermissions: permissions,
      actions: ["toggleMode"],
      async render(_request, context) {
        return {
          title: "工作流模式",
          data: { enabled: current.snapshot(context).mode },
          children: [],
          live: true,
        };
      },
      async act(input, context) {
        await action({ action: input.id, value: input.value }, context);
      },
    },
    {
      id: "pal.workflow.canvas",
      slot: "pal.ui.panel",
      scope: "conversation",
      hostRenderer: "workflow-canvas-host",
      requiredPermissions: permissions,
      commands: ["pal.workflow.presentation.act"],
      viewLimits: { maxChars: 5_000_000, maxValues: 50_000 },
      async render(request, context) {
        const flow = request.resource
          ? current.store.flow(request.resource)
          : undefined;
        if (!canViewWorkflowCanvas(flow, context))
          throw new Error("工作流画布不可用，请从原会话重新打开。");
        return {
          title: flow.graph.title || "工作流画布",
          data: {
            flow,
            canEdit: flow.status === "draft" && flow.parentSessionId === context.sessionId,
            models: context.projectId && host.scheduling?.options
              ? (await host.scheduling.options(context.projectId).catch(() => undefined))?.models ?? [] : [],
          },
          children: [],
          live: true,
          width: "wide",
        };
      },
    },
    {
      id: "pal.workflow.panel",
      slot: "pal.ui.panel",
      scope: "project",
      hostRenderer: "workflow-panel-host",
      requiredPermissions: permissions,
      launcher: {
        title: "工作流",
        description: "创建和管理定时工作流",
        icon: "box",
      },
      commands: ["pal.workflow.presentation.act"],
      viewLimits: { maxChars: 5_000_000, maxValues: 50_000 },
      async render(_request, context) {
        const snapshot = current.snapshot(context);
        const models =
          context.projectId && host.scheduling?.options
            ? await host.scheduling
                .options(context.projectId)
                .catch(() => undefined)
            : undefined;
        return {
          title: "工作流",
          data: { ...snapshot, models: models?.models ?? [] },
          children: [],
          live: true,
          width: "wide",
        };
      },
    },
  ];
  const registered = await definePlugin((pal) => {
    for (const slot of manifest.declarations.consumes.slots)
      pal.slots.contribute(slot);
    for (const declaration of manifest.declarations.provides.commands) {
      pal.command.register({
        ...declaration,
        visibility: "private",
        readOnly: declaration.readOnly,
        requiredPermissions: declaration.requiredPermissions,
        inputSchema: declaration.inputSchema,
        async run(input, execution) {
          if (declaration.id.endsWith(".read"))
            return {
              ...current.snapshot(execution.context, execution.request.toolCallId),
              models: execution.context.projectId && host.scheduling?.options
                ? (await host.scheduling.options(execution.context.projectId).catch(() => undefined))?.models ?? [] : [],
            };
          return action(input, execution.context, execution.request.toolCallId);
        },
      });
    }
    for (const contribution of ui) pal.ui.register(contribution);
  }).activate(host);
  return {
    ...registered,
    tools: [
      {
        definition: tool("workflow_generate"),
        observeInputDelta: (delta, context) => streamingPreview.accept(delta, context),
        clearInputPreview: (context) => streamingPreview.clear(context),
        async prepare(input) {
          return { input, preview: null, executionTimeoutMs: 1_800_000 };
        },
        execute: (input, context) => current.generate(input, context),
      },
      {
        definition: tool("workflow_resume"),
        async prepare(input) {
          return { input, preview: null, executionTimeoutMs: 1_800_000 };
        },
        execute: (input, context) => current.resume(input, context),
      },
    ],
    promptSections: [
      {
        id: "pal.workflow.mode",
        async provide(request) {
          if (
            !request.projectId ||
            !(await current.store.modeForRun(
              request.projectId,
              request.sessionId,
            ))
          )
            return undefined;
          return WORKFLOW_MODE_GUIDANCE;
        },
      },
    ],
  };
};

export const deactivate: NonNullable<PluginModule["deactivate"]> = async () => {
  service?.dispose();
  service = undefined;
};
