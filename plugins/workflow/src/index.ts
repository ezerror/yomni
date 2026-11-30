import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import { toolProviderContributions } from "@yomni/plugin-sdk/tool-provider";
import type { PluginContext } from "@yomni/contracts/plugin";
import type { AgentPluginCapabilities } from "@yomni/plugin-sdk/agent";

import manifest from "../yomni-manifest.json";
import { definePlugin, type PluginModule } from "@yomni/plugin-sdk";
import { declaredTool } from "@yomni/plugin-sdk/agent";
import type {
  PluginPermissionDefinition,
  PluginUiRenderer,
  ToolContext,
} from "@yomni/contracts";
import {
  canViewWorkflowCanvas,
  WorkflowService,
  WORKFLOW_WORKBENCH_ID,
} from "./service";
import { WORKFLOW_MODE_GUIDANCE } from "./mode-guidance";
import { StreamingWorkflowPreview } from "./stream-preview";
import {
  WORKFLOW_AUTOMATION_OVERVIEW,
  workflowAutomationOverviewService,
} from "./automation-overview";

type DomainPluginContext = PluginContext & AgentPluginCapabilities;

let service: WorkflowService | undefined;
const streamingPreview = new StreamingWorkflowPreview();
const tool = (id: string) => declaredTool(manifest, id);
const permissions = ["yomni.storage.read", "yomni.storage.write"] as const;

const activateContributions: PluginModule<DomainPluginContext>["activate"] =
  async (host) => {
    service = new WorkflowService(host);
    await service.initialize();
    const current = service;
    host.lifetime.defer(() => current.events.close());
    const action = (
      input: unknown,
      context: ToolContext,
      toolCallId?: string,
      projectWide = false,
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
        projectWide,
      );
    };
    const renderers: PluginUiRenderer[] = [
      {
        id: "yomni.workflow.toggle",
        scope: "project",
        composerMode: {
          title: "Workflow",
          description: "Design an editable workflow",
          locales: {
            "zh-CN": { title: "工作流", description: "设计可编辑的工作流" },
          },
          alias: "workflow",
          action: "toggleMode",
        },
        requiredPermissions: permissions,
        actions: ["toggleMode"],
        async render(request, context) {
          return {
            title: request.locale.startsWith("zh")
              ? "工作流模式"
              : "Workflow mode",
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
        id: "yomni.workflow.canvas",
        scope: "conversation",
        hostRenderer: "workflow-canvas-host",
        requiredPermissions: permissions,
        commands: ["yomni.workflow.presentation.act"],
        viewLimits: { maxChars: 5_000_000, maxValues: 50_000 },
        async render(request, context) {
          const flow = request.resource
            ? current.store.flow(request.resource)
            : undefined;
          if (!canViewWorkflowCanvas(flow, context))
            throw new Error("工作流画布不可用，请从原会话重新打开。");
          return {
            title:
              flow.graph.title ||
              (request.locale.startsWith("zh")
                ? "工作流画布"
                : "Workflow canvas"),
            data: {
              flow,
              canEdit:
                flow.status === "draft" &&
                flow.parentSessionId === context.sessionId,
              ...(await current.options(context)),
              locale: request.locale,
            },
            children: [],
            live: true,
            width: "wide",
          };
        },
      },
      {
        id: WORKFLOW_WORKBENCH_ID,
        hostRenderer: "workbench",
        requiredPermissions: [...permissions, "yomni.runs.schedule"],
        workbench: {
          title: "Workflows",
          icon: "waypoints",
          order: -90,
          locales: { "zh-CN": { title: "工作流" } },
        },
        actions: [
          "createWorkflow",
          "updateWorkflow",
          "removeWorkflow",
          "runWorkflow",
          "eventCatalog",
          "eventConfigure",
          "eventPause",
          "eventRetry",
          "eventRemove",
          "stop",
          "resume",
          "refresh",
        ],
        actionLimits: { maxValueChars: 150000, timeoutMs: 10000 },
        viewLimits: { maxChars: 5_000_000, maxValues: 50_000 },
        async act(input, context) {
          await action(
            { action: input.id, value: input.value },
            context,
            undefined,
            true,
          );
        },
        async render(request, context) {
          return {
            title: request.locale.startsWith("zh") ? "工作流" : "Workflows",
            data: {
              ...current.snapshot(context, undefined, true),
              ...(await current.options(context)),
              ...(await current.eventSnapshot(context)),
              selectedWorkflowId: request.resource,
              currentProjectId: context.projectId,
              canCreate: !!host.services?.runScheduling,
              locale: request.locale,
            },
            children: [],
            live: true,
            width: "wide",
          };
        },
      },
    ];
    const registered = await definePlugin<DomainPluginContext>((yomni) => {
      for (const slot of manifest.declarations.consumes.slots)
        yomni.slots.contribute(slot);
      for (const declaration of manifest.declarations.provides.commands) {
        yomni.command.register({
          ...declaration,
          visibility: "private",
          readOnly: declaration.readOnly,
          requiredPermissions: declaration.requiredPermissions,
          inputSchema: declaration.inputSchema,
          async run(input, execution) {
            if (declaration.id.endsWith(".read"))
              return {
                ...current.snapshot(
                  execution.context,
                  execution.request.toolCallId,
                ),
                ...(await current.options(execution.context)),
              };
            return action(
              input,
              execution.context,
              execution.request.toolCallId,
            );
          },
        });
      }
      for (const contribution of renderers) yomni.ui.renderer(contribution);
    }).activate(host);
    return {
      ...registered,
      permissions: manifest.declarations.provides
        .permissions as readonly PluginPermissionDefinition[],
      services: {
        ...registered?.services,
        [WORKFLOW_AUTOMATION_OVERVIEW]:
          workflowAutomationOverviewService(current),
      },
      tools: [
        {
          definition: tool("workflow_generate"),
          observeInputDelta: (delta, context) =>
            streamingPreview.accept(delta, context),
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
          id: "yomni.workflow.mode",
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

export const deactivate: NonNullable<
  PluginModule<DomainPluginContext>["deactivate"]
> = async () => {
  service?.dispose();
  service = undefined;
};

export const activate: typeof activateContributions = async (host) =>
  toolProviderContributions(
    host,
    agentSupportContributions(host, (await activateContributions(host)) ?? {}),
  );
