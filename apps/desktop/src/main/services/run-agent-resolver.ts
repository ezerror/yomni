import type {
  AgentRuntime,
  AgentRuntimeDependencies,
  AgentRuntimeFactory,
  ModelAdapter,
  ChatMessage,
  RunId,
  StartRunInput,
} from "@anypal/contracts";
import type { ToolExecutor } from "@anypal/agent-host";
import { resolveModelBudget } from "@anypal/model-catalog";
import type { RunAttachmentPort } from "./run-attachment-port";
import {
  withBrowserAnnotationContext,
  withUserImages,
} from "../model/user-image-adapter";
import type { ModelProfileService } from "./model-profile-service";
import { HostError } from "../infrastructure/host-error";
import {
  approvedPlanInHistory,
  executionModeInstructions,
  planningExecutor,
} from "./execution-mode";

type ResolvedProfile = Awaited<ReturnType<ModelProfileService["resolve"]>>;
export type ModelAdapterFactory = (
  profile: ResolvedProfile,
  input: StartRunInput,
) => ModelAdapter;

/** Selects an external Agent runtime or composes the configured in-process provider. */
export class RunAgentResolver {
  constructor(
    private readonly connections: ModelProfileService["connections"],
    private readonly createAgent: AgentRuntimeFactory,
    private readonly createAdapter: ModelAdapterFactory,
    private readonly attachments?: Pick<RunAttachmentPort, "image"> &
      Partial<Pick<RunAttachmentPort, "resolve">>,
    private readonly collectContext?: AgentRuntimeDependencies["collectContext"],
    private readonly collectPromptSections?: AgentRuntimeDependencies["collectPromptSections"],
    private readonly executor?: ToolExecutor,
  ) {}

  /** Host/network-only tools do not need a remote file-change baseline. */
  requiresWorkspaceCapture(
    name: string,
    context: import("@anypal/contracts").ToolContext,
    input?: unknown,
  ): boolean {
    const tool = this.executor
      ?.definitions(context)
      .find((item) => item.id === name.replace(/-/g, "_"));
    if (!tool) return true;
    return (
      tool.requiredPermissions.some(
        (permission) =>
          permission === "pal.fs.write" || permission === "pal.process.spawn",
      ) && !this.isReadOnlyTool(name, context, input)
    );
  }

  /** Unknown tools and commands remain barriers; declared independent reads do not. */
  isReadOnlyTool(
    name: string,
    context: import("@anypal/contracts").ToolContext,
    input?: unknown,
  ): boolean {
    name = name.replace(/-/g, "_");
    const tool = this.executor
      ?.definitions(context)
      .find((item) => item.id === name);
    if (!tool) return false;
    const effects = this.executor?.hasWorkspaceEffects(name, input, context);
    if (effects !== undefined) return !effects;
    return (
      !!tool &&
      (tool.executionKind === "interaction" ||
        tool.concurrency === "independent-read") &&
      !tool.requiredPermissions.some(
        (permission) =>
          permission === "pal.fs.write" || permission === "pal.process.spawn",
      )
    );
  }

  async resolve(
    profile: ResolvedProfile,
    input: StartRunInput,
    runId: RunId,
    takeInput: NonNullable<AgentRuntimeDependencies["takeInput"]>,
    delegate?: {
      execution: import("@anypal/contracts").DelegateExecution;
      executor: import("@anypal/contracts").AgentToolExecutor;
      independent?: boolean;
      primary?: boolean;
      team?: boolean;
    },
    history: readonly ChatMessage[] = [],
  ): Promise<AgentRuntime> {
    if (delegate && profile.connection?.kind === "agent")
      throw new HostError(
        "INVALID_STATE",
        "run-agent",
        "当前 Agent 连接不支持受控子运行",
        false,
      );
    switch (profile.connection?.kind) {
      case "agent":
        if (!this.connections)
          throw new HostError(
            "CONNECTION_FAILED",
            "run-agent",
            "Agent 连接服务不可用",
            false,
          );
        if (
          input.executionMode &&
          input.executionMode !== "default" &&
          profile.connection.adapterId !== "codex"
        )
          throw new HostError(
            "INVALID_STATE",
            "run-agent",
            "This execution mode is unavailable for the selected agent connection",
            false,
          );
        {
          const runtime = await this.connections.runtime(profile.id, input);
          const attachments = this.attachments;
          if (!attachments?.resolve) return runtime;
          const resolve = attachments.resolve.bind(attachments);
          return {
            async *run(request) {
              yield* runtime.run(
                await withBrowserAnnotationContext(request, { resolve }),
              );
            },
          };
        }
      case undefined:
      case "api":
      case "account":
        break;
      default: {
        const unhandled: never = profile.connection;
        void unhandled;
        throw new HostError(
          "INVALID_STATE",
          "run-agent",
          "不支持的 Agent 连接",
          false,
        );
      }
    }
    const model = this.createAdapter(profile, input);
    const planExecutor =
      input.executionMode === "plan" && this.executor
        ? planningExecutor(this.executor, approvedPlanInHistory(history))
        : undefined;
    const modeInstructions = () =>
      planExecutor?.isApproved()
        ? "The user explicitly approved the submitted plan through approve_plan. Implement it now using the available tools, verify the result, and report what changed. Do not ask for approval again."
        : executionModeInstructions(input.executionMode);
    return this.createAgent({
      ...(this.collectContext ? { collectContext: this.collectContext } : {}),
      ...(this.collectPromptSections || delegate || modeInstructions()
        ? {
            collectPromptSections: async (
              request: import("@anypal/contracts").PromptSectionRequest,
            ) => [
              ...((await this.collectPromptSections?.(request)) ?? []),
              ...(modeInstructions()
                ? [
                    {
                      id: "execution-mode",
                      owner: "pal.host",
                      source: "Execution mode",
                      text: modeInstructions()!,
                    },
                  ]
                : []),
              ...(delegate
                ? [
                    {
                      id: "delegate-role",
                      owner: "pal.host",
                      source: delegate.primary
                        ? "Selected assistant"
                        : delegate.independent
                          ? "Task role"
                          : "Subagent",
                      text: `${delegate.primary ? "You are the user's selected assistant. Follow the saved role instructions and tool policy for this conversation. Coordinate the configured team when needed and report the result to the user." : delegate.independent ? "You are working in an independent task-owned conversation. Complete the assigned task using only the supplied tools. You may ask the user questions through the supplied interaction tools. User follow-ups retain this role and tool policy. You cannot delegate further." : "You are a delegated worker in an independent child conversation. Complete the assigned task and return a self-contained final report. You cannot delegate further or ask the user questions. Only use the supplied tools."}\n\n${delegate.execution.prompt}`,
                    },
                  ]
                : []),
              ...(delegate?.primary && delegate.team
                ? [
                    {
                      id: "selected-team",
                      owner: "pal.host",
                      source: "Team coordination",
                      text: "The user selected a team. For substantive creation, coding, investigation or review work, inspect the configured members and actually delegate a suitable bounded task using the available delegation tools. A single-file feature still qualifies: delegate implementation to a member with write tools, or delegate planning/review to a read-only member while implementing yourself. Do not treat small file count as a reason to skip collaboration, even if the saved role allows simple tasks to be done directly. Simple conversation or a user request to work without delegation may be handled directly. Respect each member's tools; never assume write access or expand permissions. Give concrete responsibilities, workspace/file scope and acceptance criteria. Avoid concurrent edits to the same files, wait for member reports, verify and integrate their results before final delivery. Keep collaboration proportional to the task: normally use one focused review pass, address confirmed material findings, then run targeted checks yourself. Do not restart a broad review after each edit or pursue speculative edge cases indefinitely. Once the requested acceptance criteria are met, deliver the result and state any verification limitations. If delegation is unavailable or fails, explain the limitation truthfully and continue only within the available authority; never claim a delegation that did not happen.",
                    },
                  ]
                : []),
            ],
          }
        : {}),
      takeInput,
      context: resolveModelBudget(profile, input.selection.model),
      model: this.attachments ? withUserImages(model, this.attachments) : model,
      diagnostics: (event) => console.info("[AgentLoop]", { runId, ...event }),
      ...(delegate
        ? { executor: delegate.executor, limits: delegate.execution.limits }
        : this.executor
          ? { executor: planExecutor ?? this.executor }
          : {}),
    });
  }
}
