import type {
  PluginModule,
  ServiceCallScope,
  ToolContext,
  ToolContribution,
  SessionId,
} from "@yomni/contracts";
import { AttachmentClient } from "@yomni/plugin-sdk/attachments";
import { McpClient } from "@yomni/plugin-sdk/connectors";
import { conversationWorkflowClient } from "@yomni/plugin-sdk/conversation-workflow";
import { SkillsClient } from "@yomni/plugin-sdk/skills";
import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import { toolProviderContributions } from "@yomni/plugin-sdk/tool-provider";
import manifest from "../yomni-manifest.json";

interface Input {
  readonly action: "resolve" | "install" | "list" | "connect" | "enable";
  readonly skillId?: string;
  readonly enabled?: boolean;
  readonly kind?: "skill" | "mcp";
  readonly planId?: string;
  readonly serverId?: string;
  readonly scope?: "project" | "global";
  readonly source?: string;
  readonly attachmentId?: string;
  readonly includeDisabled?: boolean;
}
function scope(context: ToolContext): ServiceCallScope {
  return {
    ...(context.projectId ? { projectId: context.projectId } : {}),
    ...(context.sessionId ? { sessionId: context.sessionId } : {}),
    signal: context.signal,
  };
}

/** Composes public skill, connector and content services; it owns no copy of their stores. */
export const activate: PluginModule["activate"] = async (host) => {
  const service = (alias: string) => {
    const handle = host.services?.[alias];
    if (!handle)
      throw new Error(
        "Enable and connect the required extension provider before continuing",
      );
    return handle;
  };
  const plans = new Map<string, "skill" | "mcp">();
  const attachments = (context: ToolContext) =>
    new AttachmentClient({ catalog: service("attachments") }, scope(context));
  const skills = (context: ToolContext, global = false) =>
    new SkillsClient(
      { catalog: service("skills"), management: service("skillManagement") },
      global ? { signal: context.signal } : scope(context),
    );
  const connectors = (context: ToolContext) =>
    new McpClient(
      {
        catalog: service("connectors"),
        operations: service("connectorOperations"),
      },
      scope(context),
    );
  const conversation = async (context: ToolContext) => {
    const record = await conversationWorkflowClient(
      { query: service("conversations") },
      scope(context),
    ).get(context.sessionId as SessionId);
    if (!record || record.projectId !== context.projectId)
      throw new Error(
        "Open a current conversation before using its extensions",
      );
    return record;
  };
  const checkAttachment = async (id: string, context: ToolContext) => {
    const record = await conversation(context);
    if (
      ![...record.messages, ...(record.pendingInputs ?? [])].some(
        (message) =>
          (message.role === "user" || message.role === "tool") &&
          message.attachments?.some((attachment) => attachment.id === id),
      )
    )
      throw new Error("Choose an attachment from this conversation");
  };
  const discovery = async (context: ToolContext) => {
    const workspaceResource = context.sessionId
      ? (await conversation(context)).workspaceBinding?.resourceId
      : undefined;
    return workspaceResource ? { workspaceResource } : {};
  };
  const preview = async (id: string, context: ToolContext) => {
    const kind = plans.get(id);
    if (!kind)
      throw new Error(
        "Resolve the extension source again before installing it",
      );
    return kind === "skill"
      ? { kind, ...(await skills(context).preview(id)) }
      : connectors(context).previewPlan(id, scope(context));
  };
  const execute = async (
    input: Input,
    context: ToolContext,
  ): Promise<unknown> => {
    const configuration = {
      projectId: input.scope === "global" ? null : (context.projectId ?? null),
      ...(input.scope !== "global" && context.sessionId
        ? { sessionId: context.sessionId }
        : {}),
    };
    if (input.action === "list") {
      const list = await skills(context).list(await discovery(context));
      return {
        skills: list.filter(
          (item) =>
            input.includeDisabled ||
            (item.enabled && item.scopeEnabled && !item.shadowed),
        ),
        mcp: await connectors(context).listForTools(configuration),
      };
    }
    if (input.action === "enable") {
      if (!input.skillId) throw new Error("Choose an installed skill");
      const found = (await skills(context).list(await discovery(context))).find(
        (item) =>
          item.id === input.skillId || item.invocationId === input.skillId,
      );
      if (!found) throw new Error("Choose a skill from the current catalog");
      await skills(context, input.scope === "global").setEnabled(
        [found.id],
        input.enabled ?? true,
        input.scope === "global"
          ? {}
          : {
              ...(context.projectId ? { projectId: context.projectId } : {}),
              ...(context.sessionId ? { sessionId: context.sessionId } : {}),
            },
      );
      return (await skills(context).list(await discovery(context))).find(
        (item) => item.id === found.id,
      );
    }
    if (input.action === "connect") {
      if (!input.serverId) throw new Error("Choose an existing connector");
      await connectors(context).connect(input.serverId, configuration);
      return (await connectors(context).listForTools(configuration)).find(
        (item) => item.id === input.serverId,
      );
    }
    if (input.action === "resolve") {
      if (!!input.source === !!input.attachmentId)
        throw new Error("Choose one source or conversation attachment");
      if (input.attachmentId)
        await checkAttachment(input.attachmentId, context);
      if (input.kind === "mcp") {
        let source = input.source ?? "";
        if (input.attachmentId) {
          const content = await attachments(context).extract(
            input.attachmentId,
          );
          if (content.text.length > 100_000 || content.truncated)
            throw new Error(
              "Choose a connector configuration smaller than 100 KB",
            );
          source = content.text;
        }
        const result = await connectors(context).resolveSource(
          source,
          scope(context),
        );
        for (const plan of result.plans) plans.set(plan.id, "mcp");
        return result;
      }
      const result = await skills(context).resolve({
        ...(input.source ? { source: input.source } : {}),
        ...(input.attachmentId ? { attachmentId: input.attachmentId } : {}),
      });
      for (const plan of result.plans ?? []) plans.set(plan.id, "skill");
      return result;
    }
    if (input.action === "install") {
      if (!input.planId)
        throw new Error("Resolve an extension source before installing it");
      const plan = await preview(input.planId, context);
      if (plan.kind === "mcp")
        return connectors(context).installPlan(
          input.planId,
          input.scope ?? "global",
          scope(context),
        );
      const workspaceResource =
        input.scope === "global"
          ? undefined
          : (await conversation(context)).workspaceBinding?.resourceId;
      if (input.scope !== "global" && !workspaceResource)
        throw new Error(
          "Choose a conversation workspace or install this skill globally",
        );
      return skills(context, input.scope === "global").install(input.planId, {
        ...(workspaceResource ? { workspaceResource } : {}),
        activation: "enable",
      });
    }
    throw new Error("Choose an available extension action");
  };
  const tools: ToolContribution[] = manifest.tools.map((definition) =>
    definition.id === "attachment_read"
      ? {
          definition,
          async prepare(input, context) {
            await checkAttachment(
              (input as { attachmentId: string }).attachmentId,
              context,
            );
            return { input, preview: input, executionTimeoutMs: 300_000 };
          },
          async execute(input, context) {
            const value = input as { attachmentId: string; offset?: number };
            await checkAttachment(value.attachmentId, context);
            return attachments(context).read(
              value.attachmentId,
              value.offset,
              context.signal,
            );
          },
        }
      : {
          definition,
          async prepare(raw, context) {
            const input = raw as Input;
            if (input.attachmentId)
              await checkAttachment(input.attachmentId, context);
            return {
              input,
              preview:
                input.action === "install"
                  ? {
                      action: "install",
                      ...(await preview(input.planId ?? "", context)),
                      scope: input.scope ?? "project",
                    }
                  : input,
              executionTimeoutMs: 180_000,
            };
          },
          execute: (input, context) => execute(input as Input, context),
        },
  );
  host.lifetime.defer(() => plans.clear());
  return toolProviderContributions(
    host,
    agentSupportContributions(host, { tools }),
  );
};
