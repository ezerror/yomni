import type {
  AgentRuntime,
  AgentRuntimeDependencies,
  AgentRuntimeFactory,
  ModelAdapter,
  RunId,
  StartRunInput,
} from "./domain";
import { ToolCatalogExecutor, TOOL_SEARCH_NAME } from "@yomni/tool-runtime";
import type { RunToolExecutors as ToolExecutor } from "./run-tool-executors";
import { resolveModelBudget } from "@yomni/model-catalog";
import type { RunAttachmentPort } from "./run-attachment-port";
import {
  withAnnotationContext,
  withUserImages,
} from "./user-image-adapter";
import type { ModelProfileService } from "./model-profile-service";
import { HostError } from "./host-error";
import { executionModeInstructions } from "./execution-mode";
import type { PersistedToolWait } from "@yomni/contracts/run-state";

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

  async prepareTools(context: import("./domain").ToolContext, wait?: PersistedToolWait): Promise<void> {
    await this.executor?.open(context, wait);
  }
  async closeTools(context: import("./domain").ToolContext): Promise<void> {
    await this.executor?.closeRun(context);
  }

  /** Host/network-only tools do not need a remote file-change baseline. */
  requiresWorkspaceCapture(
    name: string,
    context: import("./domain").ToolContext,
    input?: unknown,
  ): boolean {
    if (name === TOOL_SEARCH_NAME) return false;
    const tool = this.executor
      ?.definitions(context)
      .find((item) => item.id === name.replace(/-/g, "_"));
    if (!tool) return true;
    return (
      tool.requiredPermissions.some(
        (permission) =>
          permission === "yomni.fs.write" ||
          permission === "yomni.process.spawn",
      ) && !this.isReadOnlyTool(name, context, input)
    );
  }

  /** Unknown tools and commands remain barriers; declared independent reads do not. */
  isReadOnlyTool(
    name: string,
    context: import("./domain").ToolContext,
    input?: unknown,
  ): boolean {
    if (name === TOOL_SEARCH_NAME) return true;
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
          permission === "yomni.fs.write" ||
          permission === "yomni.process.spawn",
      )
    );
  }

  async resolve(
    profile: ResolvedProfile,
    input: StartRunInput,
    runId: RunId,
    takeInput: NonNullable<AgentRuntimeDependencies["takeInput"]>,
    delegate?: {
      execution: import("./domain").DelegateExecution;
      executor: import("./domain").AgentToolExecutor;
      independent?: boolean;
      primary?: boolean;
      manager?: boolean;
      team?: boolean;
    },
  ): Promise<AgentRuntime> {
    if (input.selection.harness && profile.connection?.kind === "agent")
      throw new HostError(
        "INVALID_STATE",
        "run-agent",
        "This CLI connection uses its own harness. Choose an API or account model to change harness.",
        false,
      );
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
          const runtime = await this.connections.runtime(profile.id, input, {
            nativeConnection: {
              selection: input.selection,
              ...(input.executionMode ? { executionMode: input.executionMode } : {}),
            },
            externalToolsAllowed: true,
            model: {
              stream: (request) => this.createAdapter(profile, input).stream(request),
            },
            context: resolveModelBudget(profile, input.selection.model),
            ...(this.executor ? { executor: new ToolCatalogExecutor(this.executor) } : {}),
          });
          const attachments = this.attachments;
          if (!attachments?.resolve) return runtime;
          const resolve = attachments.resolve.bind(attachments);
          return {
            async *run(request) {
              yield* runtime.run(
                await withAnnotationContext(request, { resolve }),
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
    const executor = delegate?.executor ?? this.executor;
    const modeInstructions = () =>
      executionModeInstructions(input.executionMode);
    const roleInstructions = input.turnExecutor
      ? "You are the assistant selected for this turn only. Answer the current request using the conversation history and follow your role instructions and tool policy. Do not delegate."
      : delegate?.primary
      ? "You are the user's selected assistant. Follow the saved role instructions and tool policy for this conversation. Coordinate the configured team when needed and report the result to the user."
      : delegate?.independent
        ? "You are working in an independent task-owned conversation. Complete the assigned task using only the supplied tools. You may ask the user questions through the supplied interaction tools. User follow-ups retain this role and tool policy. You cannot delegate further."
        : delegate?.manager
          ? "You are a manager in this team working on a delegated assignment. Use the team tools to list your direct reports, assign the appropriate worker a concrete part of the task, and wait for the result before reporting. Your own work tools are restricted to your role. Use actual worker reports and tool results as evidence. You cannot ask the user questions."
          : "You are a delegated worker in an independent child conversation. Complete the assigned task and return a self-contained final report. You cannot delegate further or ask the user questions. Only use the supplied tools.";
    const routeId = input.selection.harness;
    const runtimeId = profile.harnesses?.find(({ id }) => id === routeId)?.runtimeId ?? routeId;
    const createAgent: AgentRuntimeFactory = runtimeId
      ? (dependencies) => this.createAgent(dependencies, runtimeId)
      : this.createAgent;
    return createAgent({
      externalToolsAllowed: !delegate,
      apiConnection: {
        selection: input.selection,
        executionMode: input.executionMode,
      },
      ...(this.collectContext ? { collectContext: this.collectContext } : {}),
      ...(this.collectPromptSections || delegate || modeInstructions()
        ? {
            collectPromptSections: async (
              request: import("./domain").PromptSectionRequest,
            ) => [
              ...((await this.collectPromptSections?.(request)) ?? []),
              ...(modeInstructions()
                ? [
                    {
                      id: "execution-mode",
                      owner: "yomni.host",
                      source: "Execution mode",
                      text: modeInstructions()!,
                    },
                  ]
                : []),
              ...(delegate
                ? [
                    {
                      id: "delegate-role",
                      owner: "yomni.host",
                      source: delegate.primary
                        ? "Selected assistant"
                        : delegate.independent
                          ? "Task role"
                          : "Subagent",
                      text: `${roleInstructions}\n\n${delegate.execution.prompt}`,
                    },
                  ]
                : []),
              ...(delegate?.primary && delegate.team
                ? [
                    {
                      id: "selected-team",
                      owner: "yomni.host",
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
      ...(executor ? { executor: new ToolCatalogExecutor(executor) } : {}),
      ...(delegate ? { limits: delegate.execution.limits } : {}),
    });
  }
}
