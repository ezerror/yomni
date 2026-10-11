import type {
  AgentRuntime,
  AgentRuntimeDependencies,
  AgentRuntimeFactory,
  ModelAdapter,
  ChatMessage,
  RunId,
  StartRunInput,
} from "@modera/contracts";
import type { ToolExecutor } from "@modera/agent-host";
import { resolveModelBudget } from "@modera/model-catalog";
import type { RunAttachmentPort } from "./run-attachment-port";
import { withUserImages } from "../model/user-image-adapter";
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
    private readonly attachments?: Pick<RunAttachmentPort, "image">,
    private readonly collectContext?: AgentRuntimeDependencies["collectContext"],
    private readonly collectPromptSections?: AgentRuntimeDependencies["collectPromptSections"],
    private readonly executor?: ToolExecutor,
  ) {}

  async resolve(
    profile: ResolvedProfile,
    input: StartRunInput,
    runId: RunId,
    takeInput: NonNullable<AgentRuntimeDependencies["takeInput"]>,
    delegate?: {
      execution: import("@modera/contracts").DelegateExecution;
      executor: import("@modera/contracts").AgentToolExecutor;
      independent?: boolean;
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
        return this.connections.runtime(profile.id, input);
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
              request: import("@modera/contracts").PromptSectionRequest,
            ) => [
              ...((await this.collectPromptSections?.(request)) ?? []),
              ...(modeInstructions()
                ? [
                    {
                      id: "execution-mode",
                      owner: "host",
                      source: "Execution mode",
                      text: modeInstructions()!,
                    },
                  ]
                : []),
              ...(delegate
                ? [
                    {
                      id: "delegate-role",
                      owner: "host",
                      source: delegate.independent ? "Task role" : "Subagent",
                      text: `${delegate.independent ? "You are working in an independent task-owned conversation. Complete the assigned task using only the supplied tools. You may ask the user questions through the supplied interaction tools. User follow-ups retain this role and tool policy. You cannot delegate further." : "You are a delegated worker in an independent child conversation. Complete the assigned task and return a self-contained final report. You cannot delegate further or ask the user questions. Only use the supplied tools."}\n\n${delegate.execution.prompt}`,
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
