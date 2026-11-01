import { prepareConversationExecution } from "./conversation-execution";
import type { AgentRuntimeFactory } from "@anypal/contracts";
import { randomUUID } from "node:crypto";
import type { RunAttachmentPort } from "./run-attachment-port";
import type {
  SessionId,
  ChatMessage,
  RunEvent,
  RunId,
  RunSnapshot,
  StartRunInput,
  StartedRun,
  ScheduledRunOptions,
  ScheduledRunTarget,
} from "@anypal/contracts";
import { SessionEventJournal, type ToolExecutor } from "@anypal/agent-host";
import type { ConversationService } from "./conversation-service";
import type { ModelProfileService } from "./model-profile-service";
import { RunLiveState } from "./run-live-state";
import { RunInputService } from "./run-input-service";
import {
  SessionCleanupService,
  type SessionCleanupDelivery,
} from "./session-cleanup-service";
import { RunObservationService } from "./run-observation-service";
import { RunCheckpointService } from "./run-checkpoint-service";
import { RunTerminalCommitter } from "./run-terminal-committer";
import { RunEventPublisher } from "./run-event-publisher";
import { RunQueueContinuation } from "./run-queue-continuation";
import { RunQueuedInterruption } from "./run-queued-interruption";
import { RunStartService } from "./run-start-service";
import { RunExecutionService } from "./run-execution-service";
import { SessionInputQueue, type EnqueueInput } from "./session-input-queue";
import { SessionSchedulingService } from "./session-scheduling-service";
import { RunRegistry } from "./run-registry";
import { DelegationService } from "./delegation-service";
import { HostError } from "../infrastructure/host-error";
import { prepareScheduledContext } from "./scheduled-context";
import { recordRunStartTiming } from "./run-start-timing";
import {
  RunAgentResolver,
  type ModelAdapterFactory,
} from "./run-agent-resolver";
export type { ModelAdapterFactory } from "./run-agent-resolver";

export type RunEventSink = (event: RunEvent) => void;
export class RunService {
  resolveExecutor?: import("./conversation-execution").ResolveConversationExecutor;
  executorAvailable?: (
    reference: import("@anypal/contracts").ConversationExecutorRef,
    context: import("@anypal/contracts").ToolContext,
  ) => boolean;
  private updatingApplication = false;
  async hasUnsettledWork(): Promise<boolean> {
    return (
      this.pendingPreparations.size > 0 ||
      this.registry.hasUnsettledWork() ||
      (await this.list()).some((run) =>
        ["starting", "running", "pause-requested", "paused"].includes(
          run.status,
        ),
      )
    );
  }
  suspendForUpdate(): () => void {
    this.updatingApplication = true;
    return () => {
      this.updatingApplication = false;
    };
  }
  private assertNotUpdating(): void {
    if (this.updatingApplication)
      throw new Error("Application update installation is in progress");
  }
  readonly delegation: DelegationService;
  private readonly runInputs: RunInputService;
  private readonly cleanup: SessionCleanupService;
  private readonly observations: RunObservationService;
  private readonly checkpoints: RunCheckpointService;
  private readonly terminal: RunTerminalCommitter;
  private readonly events: RunEventPublisher;
  private readonly queue: SessionInputQueue;
  private readonly continuation: RunQueueContinuation;
  private readonly interruption: RunQueuedInterruption;
  private readonly starter: RunStartService;
  private readonly execution: RunExecutionService;
  private readonly scheduling: SessionSchedulingService;
  private readonly agentResolver: RunAgentResolver;
  private readonly registry = new RunRegistry();
  private workspacePreparation?: {
    plan(
      context: import("@anypal/contracts").ToolContext,
    ): Promise<
      { id: string; title: string; completedTitle: string } | undefined
    >;
    prepare(
      id: string,
      context: import("@anypal/contracts").ToolContext,
      report: (update: { label: string; detail?: string }) => Promise<void>,
    ): Promise<{ resourceId: string; path: string }>;
    bind(
      projectId: string,
      sessionId: string,
      resource: { resourceId: string; path: string },
    ): Promise<void>;
  };
  private readonly pendingPreparations = new Map<
    RunId,
    {
      sessionId: SessionId;
      controller: AbortController;
      fallback: boolean;
      committing: boolean;
    }
  >();
  setWorkspacePreparation(
    value: NonNullable<RunService["workspacePreparation"]>,
  ): void {
    this.workspacePreparation = value;
  }
  setWorkspaceLease(
    acquire: (
      input: StartRunInput,
      signal: AbortSignal,
    ) => Promise<import("@anypal/contracts").WorkspaceLease>,
  ): void {
    this.starter.setWorkspaceLease(acquire);
  }
  isSessionBusy(sessionId: string): boolean {
    return (
      [...this.pendingPreparations.values()].some(
        (item) => item.sessionId === sessionId,
      ) ||
      this.registry.isStarting(sessionId as SessionId) ||
      this.registry.hasActiveSession(sessionId as SessionId)
    );
  }
  async bindScheduledSource(
    sessionId: SessionId,
    source: NonNullable<
      import("@anypal/contracts").Conversation["scheduledSource"]
    >,
  ): Promise<void> {
    const token = this.registry.reserve(
      sessionId,
      "binding scheduled task source",
    );
    if (!token)
      throw new HostError(
        "CONFLICT",
        "run",
        "Task conversation is already starting or being updated",
        true,
      );
    try {
      await this.conversations.setScheduledSource(sessionId, source, () =>
        this.registry.hasActiveSession(sessionId),
      );
    } finally {
      this.registry.release(sessionId, token);
    }
  }
  async inspectScheduledTarget(
    target: import("@anypal/contracts").ScheduledRunTarget,
    runId?: string,
    owner?: string,
  ): ReturnType<import("@anypal/contracts").PluginSchedulingApi["inspect"]> {
    return this.scheduling.inspect(target, runId, owner);
  }
  stopScheduledRun(
    owner: string,
    target: import("@anypal/contracts").ScheduledRunTarget,
    runId: string,
  ): Promise<void> {
    return this.scheduling.stop(target, runId, owner);
  }
  scheduledRunResult(
    owner: string,
    target: import("@anypal/contracts").ScheduledRunTarget,
    runId: string,
  ): Promise<import("@anypal/contracts").ScheduledRunResult> {
    return this.scheduling.result(target, runId, owner);
  }
  scheduledRunSnapshot(
    owner: string,
    target: import("@anypal/contracts").ScheduledRunTarget,
    runId: string,
  ): Promise<import("@anypal/contracts").ScheduledRunSnapshot> {
    return this.scheduling.snapshot(target, runId, owner);
  }
  scheduledTaskWorkspace(
    owner: string,
    target: import("@anypal/contracts").ScheduledRunTarget,
  ): Promise<import("@anypal/contracts").ScheduledTaskWorkspace | undefined> {
    return this.scheduling.workspace(target, owner);
  }

  /** A task-owned ordinary run keeps the same executor binding and lifecycle as chat. */
  async startScheduledRun(
    owner: string,
    targetInput: ScheduledRunTarget,
    prompt: string,
    signal: AbortSignal,
    optionsInput?: ScheduledRunOptions,
  ): Promise<StartedRun> {
    const target = structuredClone(targetInput);
    const options = optionsInput ? structuredClone(optionsInput) : undefined;
    const scope =
      target.projectId === "independent"
        ? (target.authorizationProjectId ?? target.projectId)
        : target.projectId;
    let requiresExecutor = !!options?.executor;
    const authorize = () => {
      signal.throwIfAborted();
      if (requiresExecutor && !this.canStartScheduledRole(owner, scope))
        throw new Error("Executor task execution is unavailable in this scope");
    };
    authorize();
    const sessionId = target.sessionId as SessionId;
    const token = this.registry.reserve(sessionId, "starting scheduled run");
    if (!token)
      throw new HostError("CONFLICT", "run", "Task is already starting", true);
    try {
      const conversation = await this.scheduling.owned(target, owner);
      requiresExecutor ||= !!conversation.executionBinding;
      authorize();
      if (conversation.scheduledSource?.workspace?.released)
        throw new Error(
          "Task workspace was released; this conversation cannot run again",
        );
      if (conversation.delegateExecution)
        throw new Error(
          "Use the host conversation input path to follow up on a role task",
        );
      return await this.startReserved(
        {
          projectId: target.projectId,
          sessionId,
          selection: target.selection,
          content: prompt,
          ...(options?.executor ? { executor: options.executor } : {}),
        },
        undefined,
        token,
        false,
        signal,
        authorize,
      );
    } finally {
      this.registry.release(sessionId, token);
    }
  }

  async startScheduledRole(
    owner: string,
    targetInput: import("@anypal/contracts").ScheduledRunTarget,
    roleInput: import("@anypal/contracts").DelegateDefinition,
    prompt: string,
    signal: AbortSignal,
    optionsInput?: import("@anypal/contracts").ScheduledRoleOptions,
  ): Promise<StartedRun> {
    const target = structuredClone(targetInput);
    const role = structuredClone(roleInput);
    const options =
      optionsInput === undefined ? undefined : structuredClone(optionsInput);
    if (
      options !== undefined &&
      (!options ||
        typeof options !== "object" ||
        !Array.isArray(options.workflowTools))
    )
      throw new Error("Invalid scheduled role options");
    if (
      options?.attachmentIds !== undefined &&
      (!Array.isArray(options.attachmentIds) ||
        options.attachmentIds.length > 8 ||
        options.attachmentIds.some(
          (id) =>
            typeof id !== "string" ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
              id,
            ),
        ) ||
        new Set(options.attachmentIds).size !== options.attachmentIds.length)
    )
      throw new Error("Invalid role attachment identities");
    if (
      (options?.contextMode !== undefined &&
        options.contextMode !== "compiled") ||
      (options?.contextInput !== undefined &&
        options.contextMode !== "compiled") ||
      (options?.contextMode === "compiled" &&
        (typeof options.contextInput !== "string" ||
          !options.contextInput.trim() ||
          options.contextInput.length > 100000 ||
          options.context !== undefined))
    )
      throw new Error("Invalid compiled role context");
    const scope =
      target.projectId === "independent"
        ? (target.authorizationProjectId ?? target.projectId)
        : target.projectId;
    const sessionId = target.sessionId as SessionId;
    const authorize = () => {
      signal.throwIfAborted();
      if (!this.canStartScheduledRole(owner, scope))
        throw new Error(
          "Scheduled role execution is unavailable in this scope",
        );
    };
    authorize();
    if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 100000)
      throw new Error("Invalid role task prompt");
    const selected = prepareScheduledContext(prompt, options?.context);
    const token = this.registry.reserve(sessionId, "starting scheduled role");
    if (!token)
      throw new HostError(
        "CONFLICT",
        "run",
        "Role task is already starting",
        true,
      );
    try {
      const conversation = await this.scheduling.owned(target, owner);
      if (conversation.scheduledSource?.workspace?.released)
        throw new Error(
          "Task workspace was released; this conversation cannot run again",
        );
      if (
        conversation.archived ||
        conversation.run ||
        conversation.messages.length ||
        conversation.delegateExecution ||
        conversation.delegationSource
      )
        throw new Error(
          "Role execution requires a fresh task-owned conversation",
        );
      const workspacePath = await this.workspacePath(
        target.projectId,
        sessionId,
      );
      if (
        options?.nativeExecution !== undefined &&
        typeof options.nativeExecution !== "boolean"
      )
        throw new Error("Invalid native execution option");
      if (options?.nativeExecution) {
        const source = conversation.scheduledSource;
        if (
          source?.conversationMode !== "native" ||
          source.workspace?.kind !== "git-worktree" ||
          role.tools !== "inherit" ||
          role.limits !== undefined ||
          options.workflowTools.some((id) => id !== "ask_user_question") ||
          typeof role.prompt !== "string" ||
          role.prompt.length > 32000
        )
          throw new Error(
            "Native execution requires an unrestricted native worktree task",
          );
        const input: StartRunInput = {
          projectId: target.projectId,
          sessionId,
          selection: role.selection ?? target.selection,
          content: `${selected.content}\n\n${role.prompt}`,
          ...(options.attachmentIds?.length
            ? { attachmentIds: options.attachmentIds }
            : {}),
          ...(options.contextMode === "compiled"
            ? {
                contextMode: options.contextMode,
                contextInput: options.contextInput,
              }
            : {}),
        };
        authorize();
        return await this.startReserved(
          input,
          undefined,
          token,
          true,
          signal,
          authorize,
        );
      }
      const execution = await this.delegation.resolveExecution(
        role,
        target.selection,
        {
          projectId: target.projectId,
          sessionId,
          runId: "",
          signal,
          ...(workspacePath ? { workspacePath } : {}),
        },
        { owner, ...(options ? { tools: options.workflowTools } : {}) },
      );
      const input: StartRunInput = {
        projectId: target.projectId,
        sessionId,
        content: selected.content,
        selection: execution.selection,
        ...(options?.attachmentIds?.length
          ? { attachmentIds: options.attachmentIds }
          : {}),
        ...(options?.contextMode === "compiled"
          ? {
              contextMode: options.contextMode,
              contextInput: options.contextInput,
            }
          : {}),
      };
      const preparedInput = await this.runInputs.prepare(input);
      authorize();
      await this.conversations.setScheduledRoleExecution(
        sessionId,
        target.projectId,
        owner,
        scope,
        { ...execution, roleName: role.name.trim() },
      );
      authorize();
      this.delegation.trackIndependent(owner, scope, sessionId);
      try {
        const message: ChatMessage | undefined = selected.manifest
          ? {
              id: randomUUID(),
              role: "user",
              content: selected.content,
              createdAt: new Date().toISOString(),
              selectedContext: selected.manifest,
              ...(preparedInput.attachments.length
                ? { attachments: preparedInput.attachments }
                : {}),
            }
          : undefined;
        return await this.startReserved(
          input,
          message,
          token,
          true,
          signal,
          authorize,
        );
      } catch (error) {
        this.delegation.settled(sessionId);
        throw error;
      }
    } finally {
      this.registry.release(sessionId, token);
    }
  }
  async continueScheduledRole(
    owner: string,
    targetInput: import("@anypal/contracts").ScheduledRunTarget,
    previousRunId: string,
    prompt: string,
    signal: AbortSignal,
  ): Promise<StartedRun> {
    const target = structuredClone(targetInput);
    const sessionId = target.sessionId as SessionId;
    const scope =
      target.projectId === "independent"
        ? (target.authorizationProjectId ?? target.projectId)
        : target.projectId;
    const authorize = () => {
      signal.throwIfAborted();
      if (!this.canStartScheduledRole(owner, scope))
        throw new Error(
          "Scheduled role execution is unavailable in this scope",
        );
    };
    authorize();
    if (
      typeof previousRunId !== "string" ||
      !previousRunId ||
      typeof prompt !== "string" ||
      !prompt.trim() ||
      prompt.length > 100000
    )
      throw new Error("Invalid role continuation");
    const token = this.registry.reserve(sessionId, "continuing scheduled role");
    if (!token)
      throw new HostError(
        "CONFLICT",
        "run",
        "Role task is already starting",
        true,
      );
    try {
      const conversation = await this.scheduling.owned(target, owner);
      if (conversation.scheduledSource?.workspace?.released)
        throw new Error(
          "Task workspace was released; this conversation cannot run again",
        );
      if (
        this.registry.hasActiveSession(sessionId) ||
        conversation.run?.runId !== previousRunId ||
        conversation.run.status !== "failed" ||
        !conversation.delegateExecution
      )
        throw new Error(
          "Only the current failed role run can continue in this conversation",
        );
      const input: StartRunInput = {
        projectId: target.projectId,
        sessionId,
        selection: conversation.delegateExecution.selection,
        content: prompt.trim(),
      };
      authorize();
      return await this.startReserved(
        input,
        undefined,
        token,
        true,
        signal,
        authorize,
      );
    } finally {
      this.registry.release(sessionId, token);
    }
  }
  captureScheduledTarget(
    context: import("@anypal/contracts").ToolContext,
  ): import("@anypal/contracts").ScheduledRunTarget {
    return this.scheduling.capture(context);
  }
  startSessionCleanupReplay(): Promise<void> {
    return this.cleanup.startReplay();
  }
  async deleteSession(
    sessionId: SessionId,
    forgetDerivedData = false,
  ): Promise<void> {
    return this.cleanup.deleteSession(sessionId, forgetDerivedData);
  }
  processSessionCleanups(): Promise<void> {
    return this.cleanup.process();
  }
  async requestObservation(
    owner: string,
    context: import("@anypal/contracts").ToolContext,
    selection: import("@anypal/contracts").ModelSelection,
    deliver: (
      event: import("@anypal/contracts").CompletedRunObservation,
      generate: import("@anypal/contracts").ObservationGenerator,
      signal: AbortSignal,
    ) => Promise<"done" | "retry">,
  ): Promise<void> {
    return this.observations.request(owner, context, selection, deliver);
  }
  set observationSchedule(
    callback: (
      items: readonly {
        projectId: string;
        queuedAt: number;
        checkAt?: number;
      }[],
    ) => void,
  ) {
    this.observations.schedule = callback;
  }
  async initializeObservationReplay(path: string): Promise<void> {
    return this.observations.initializeReplay(path);
  }
  async closeObservationReplay(): Promise<void> {
    await Promise.all([this.observations.close(), this.cleanup.close()]);
  }
  async deleteMessageTurn(
    sessionId: SessionId,
    projectId: string,
    messageId: string,
    revision: string,
  ): Promise<void> {
    if (
      this.checkpoints.hasPending(sessionId) ||
      this.registry.hasActiveSession(sessionId)
    )
      throw new HostError(
        "CONFLICT",
        "run",
        "Wait for the current task to finish before deleting messages",
        true,
      );
    const token = this.registry.reserve(sessionId, "delete message turn");
    if (!token)
      throw new HostError(
        "CONFLICT",
        "run",
        "Wait for the current task to finish before deleting messages",
        true,
      );
    try {
      await this.conversations.deleteMessageTurn(
        sessionId,
        projectId,
        messageId,
        revision,
      );
    } finally {
      this.registry.release(sessionId, token);
    }
  }

  async interruptWithQueued(
    input: Omit<StartRunInput, "content" | "attachmentIds"> & {
      messageId: string;
    },
  ): Promise<StartedRun> {
    await this.assertParentConversation(input.sessionId);
    return this.interruption.execute(input);
  }
  private readonly live = new RunLiveState();

  constructor(
    private readonly conversations: ConversationService,
    private readonly models: ModelProfileService,
    journal: SessionEventJournal,
    emit: RunEventSink,
    private readonly createAdapter: ModelAdapterFactory = (profile, input) =>
      models.createAdapter(profile, input),
    private readonly executor?: ToolExecutor,
    private readonly workspacePath: (
      projectId: string,
      sessionId: string,
    ) => string | undefined | Promise<string | undefined> = () => undefined,
    private readonly attachments?: RunAttachmentPort,
    private readonly collectContext?: import("@anypal/contracts").AgentRuntimeDependencies["collectContext"],
    private readonly collectPromptSections?: import("@anypal/contracts").AgentRuntimeDependencies["collectPromptSections"],
    private readonly observeRun?: (
      event: import("@anypal/contracts").CompletedRunObservation,
      generate: import("@anypal/contracts").ObservationGenerator,
      signal?: AbortSignal,
    ) => Promise<void | "done" | "retry">,
    sessionCleanup?: SessionCleanupDelivery,
    private readonly createAgent: AgentRuntimeFactory = () => {
      throw new Error(
        "AGENT_UNAVAILABLE: configure an enabled Agent runtime provider",
      );
    },
    beginChanges?: import("@anypal/contracts").BeginRunChanges,
    canDelegate: (owner: string, projectId: string) => boolean = () => false,
    private readonly canStartScheduledRole: (
      owner: string,
      projectId: string,
    ) => boolean = () => false,
    private readonly runHooks?: Pick<
      import("@anypal/agent-host").RunHookRegistry,
      "beforePrompt" | "runFinished"
    >,
  ) {
    this.delegation = new DelegationService(
      conversations,
      this.registry,
      executor,
      models,
      async (input) => {
        const token = this.registry.reserve(
          input.sessionId,
          "starting subagent",
        );
        if (!token) throw new Error("Subagent is already starting");
        try {
          return await this.startReserved(input, undefined, token, true);
        } finally {
          this.registry.release(input.sessionId, token);
        }
      },
      canDelegate,
      canStartScheduledRole,
    );
    this.runInputs = new RunInputService(models, attachments);
    this.events = new RunEventPublisher(journal, this.live, emit);
    this.agentResolver = new RunAgentResolver(
      models.connections,
      this.createAgent,
      this.createAdapter,
      attachments,
      this.collectContext,
      this.collectPromptSections,
      this.executor,
    );
    this.scheduling = new SessionSchedulingService(
      conversations,
      this.registry,
      this.live,
    );
    this.queue = new SessionInputQueue(
      conversations,
      this.runInputs,
      (runId) => this.registry.get(runId),
      (event) => this.events.publish(event),
      (event) => this.events.notify(event),
    );
    this.continuation = new RunQueueContinuation(
      conversations,
      this.queue,
      this.registry,
      (input, queued, token) => this.startReserved(input, queued, token),
    );
    this.interruption = new RunQueuedInterruption(
      conversations,
      this.queue,
      this.registry,
      (input, queued, token) => this.startReserved(input, queued, token),
    );
    this.cleanup = new SessionCleanupService(
      conversations,
      sessionCleanup,
      (id) => this.cancelSession(id),
    );
    this.checkpoints = new RunCheckpointService(conversations);
    this.starter = new RunStartService(
      conversations,
      this.runInputs,
      this.checkpoints,
      this.registry,
      this.live,
      this.workspacePath,
      this.canStartScheduledRole,
      {
        prepare: (input, stored, context) =>
          prepareConversationExecution(
            input,
            stored,
            this.resolveExecutor,
            this.delegation,
            context,
          ),
        available: (binding, context) =>
          this.executorAvailable?.(binding.reference, context) ?? false,
      },
      this.runHooks?.beforePrompt.bind(this.runHooks),
    );
    this.terminal = new RunTerminalCommitter(
      this.checkpoints,
      this.events,
      this.runHooks?.runFinished.bind(this.runHooks),
    );
    this.observations = new RunObservationService(
      conversations,
      models,
      this.createAdapter,
      (id) => this.registry.hasActiveSession(id as SessionId),
      observeRun,
    );
    this.execution = new RunExecutionService(
      conversations,
      this.events,
      this.agentResolver,
      this.queue,
      this.observations,
      this.terminal,
      this.registry,
      (input) => this.continuation.continue(input),
      (input, runId, complete) => this.settleGoal(input, runId, complete),
      (input, runId, goal) => this.continueGoal(input, runId, goal),
      Boolean(observeRun),
      beginChanges,
      this.delegation,
    );
  }

  async list(): Promise<readonly RunSnapshot[]> {
    return this.live.merge(await this.conversations.listRuns());
  }

  async start(input: StartRunInput): Promise<StartedRun> {
    const startedAt = performance.now();
    recordRunStartTiming({
      phase: "host.start.received",
      sessionId: input.sessionId,
    });
    this.assertNotUpdating();
    if (
      [...this.pendingPreparations.values()].some(
        (item) => item.sessionId === input.sessionId,
      )
    )
      throw new HostError(
        "CONFLICT",
        "run",
        "工作区正在准备，请等待完成",
        true,
      );
    // Reserve before profile/storage awaits: a competing start must never
    // reconcile the checkpoint belonging to a live execution.
    const token = this.registry.reserve(input.sessionId, "starting run");
    if (!token)
      throw new HostError("CONFLICT", "run", "当前对话已有任务正在启动", true);
    try {
      // Capture the requested root before configuration/storage awaits can change it.
      let workspacePath =
        input.workspacePath ??
        (await this.workspacePath(input.projectId, input.sessionId));
      const current =
        this.workspacePreparation || input.workspacePath
          ? await this.conversations.get(input.sessionId)
          : null;
      if (current?.workspaceBinding)
        workspacePath = await this.workspacePath(
          input.projectId,
          input.sessionId,
        );
      if (
        this.workspacePreparation &&
        current &&
        !current.messages.length &&
        !current.scheduledSource &&
        !current.delegationSource &&
        !current.delegateExecution &&
        !current.workspaceBinding &&
        input.executionMode === "default" &&
        !input.workspacePath &&
        !input.contextMode &&
        !input.workspaceGuard
      ) {
        const context: import("@anypal/contracts").ToolContext = {
          projectId: input.projectId,
          sessionId: input.sessionId,
          runId: "workspace-setup",
          signal: new AbortController().signal,
          ...(workspacePath ? { workspacePath } : {}),
        };
        const plan = await this.workspacePreparation.plan(context);
        if (plan)
          return await this.startWithWorkspacePreparation(
            input,
            token,
            plan,
            context,
          );
      }
      const started = await this.startReserved(
        { ...input, ...(workspacePath ? { workspacePath } : {}) },
        undefined,
        token,
      );
      recordRunStartTiming({
        phase: "host.start.accepted",
        sessionId: input.sessionId,
        runId: started.runId,
        elapsedMs: Math.round(performance.now() - startedAt),
      });
      return started;
    } finally {
      this.registry.release(input.sessionId, token);
    }
  }

  private async startWithWorkspacePreparation(
    input: StartRunInput,
    _token: symbol,
    plan: { id: string; title: string; completedTitle: string },
    context: import("@anypal/contracts").ToolContext,
  ): Promise<StartedRun> {
    const { attachments } = await this.runInputs.prepare(input);
    const runId = randomUUID() as RunId;
    const message: ChatMessage = {
      id: randomUUID(),
      role: "user",
      content: input.content.trim(),
      createdAt: new Date().toISOString(),
      ...(input.contextMode ? { contextMode: input.contextMode } : {}),
      ...(input.contextInput !== undefined
        ? { contextInput: input.contextInput.trim() }
        : {}),
      ...(attachments.length ? { attachments } : {}),
      setupActivity: {
        runId,
        owner: plan.id,
        title: plan.title,
        completedTitle: plan.completedTitle,
        status: "running",
        steps: [{ label: "正在准备工作空间" }],
      },
    };
    await this.conversations.stageSetup(
      input.sessionId,
      input.projectId,
      message,
    );
    const controller = new AbortController();
    this.pendingPreparations.set(runId, {
      sessionId: input.sessionId,
      controller,
      fallback: false,
      committing: false,
    });
    setImmediate(() => {
      void this.finishWorkspacePreparation(
        input,
        runId,
        message,
        plan.id,
        context,
      );
    });
    return { runId };
  }

  private async finishWorkspacePreparation(
    input: StartRunInput,
    runId: RunId,
    message: ChatMessage,
    providerId: string,
    context: import("@anypal/contracts").ToolContext,
  ): Promise<void> {
    const pending = this.pendingPreparations.get(runId);
    if (!pending || !this.workspacePreparation) return;
    const update = (
      status: NonNullable<ChatMessage["setupActivity"]>["status"],
      label: string,
      detail?: string,
    ) =>
      this.conversations.updateSetupActivity(
        input.sessionId,
        input.projectId,
        message.id,
        (activity) => ({
          ...activity,
          status,
          steps: [
            ...(activity.steps.at(-1)?.label === label
              ? activity.steps.slice(0, -1)
              : activity.steps),
            { label, ...(detail ? { detail } : {}) },
          ].slice(-20),
        }),
      );
    try {
      const binding = await this.workspacePreparation.prepare(
        providerId,
        { ...context, runId, signal: pending.controller.signal },
        (progress) => update("running", progress.label, progress.detail),
      );
      pending.controller.signal.throwIfAborted();
      pending.committing = true;
      await this.workspacePreparation.bind(
        input.projectId,
        input.sessionId,
        binding,
      );
      await update("done", "工作空间已就绪");
    } catch (error) {
      if (pending.fallback) {
        await update("done", "已改用项目工作区");
      } else if (pending.controller.signal.aborted) {
        await update("cancelled", "已取消工作空间准备");
        this.pendingPreparations.delete(runId);
        return;
      } else {
        console.warn("Workspace preparation failed", error);
        await update("failed", "工作空间准备失败，请检查插件状态后重试");
        this.pendingPreparations.delete(runId);
        return;
      }
    }
    try {
      this.pendingPreparations.delete(runId);
      const token = this.registry.reserve(
        input.sessionId,
        "starting prepared run",
      );
      if (!token)
        throw new Error("Conversation changed during workspace preparation");
      try {
        await this.startReserved(
          input,
          message,
          token,
          false,
          undefined,
          undefined,
          runId,
        );
      } finally {
        this.registry.release(input.sessionId, token);
      }
    } catch (error) {
      console.warn("Prepared run failed", error);
      await update("failed", "对话启动失败，请检查模型和工作区后重试");
    }
  }

  continueWithoutWorkspacePreparation(runId: RunId): boolean {
    const pending = this.pendingPreparations.get(runId);
    if (!pending || pending.committing) return false;
    pending.fallback = true;
    pending.controller.abort();
    return true;
  }

  private async settleGoal(
    input: StartRunInput,
    runId: RunId,
    complete: boolean,
  ): Promise<import("@anypal/contracts").Conversation["goal"]> {
    if (input.executionMode !== "goal") return undefined;
    try {
      const before = await this.conversations.get(input.sessionId);
      const goalStart =
        before?.messages.findIndex(
          (message) =>
            message.role === "user" &&
            message.executionMode === "goal" &&
            message.content === before.goal?.objective,
        ) ?? -1;
      const hasEvidence =
        goalStart >= 0 &&
        before!.messages
          .slice(goalStart + 1)
          .some(
            (message) => message.role === "tool" || !!message.toolCalls?.length,
          );
      return await this.conversations.settleGoal(
        input.sessionId,
        input.projectId,
        runId,
        complete && hasEvidence,
      );
    } catch (error) {
      console.warn("[Goal settlement]", error);
      await this.conversations
        .update(input.sessionId, { goalAction: "pause" })
        .catch(() => undefined);
      return undefined;
    }
  }

  private async continueGoal(
    input: StartRunInput,
    runId: RunId,
    goal: import("@anypal/contracts").Conversation["goal"],
  ): Promise<void> {
    if (input.executionMode !== "goal") return;
    try {
      if (
        goal?.status !== "active" ||
        this.registry.hasActiveSession(input.sessionId)
      )
        return;
      const conversation = await this.conversations.get(input.sessionId);
      if (
        !conversation ||
        conversation.pendingInputs?.length ||
        conversation.run?.runId !== runId ||
        conversation.run.status !== "completed"
      )
        return;
      const startIndex = conversation.messages.findIndex(
        (message) => message.id === conversation.run?.startMessageId,
      );
      const usedTool = conversation.messages
        .slice(startIndex + 1)
        .some(
          (message) => message.role === "tool" || !!message.toolCalls?.length,
        );
      if (!usedTool) {
        await this.conversations.update(input.sessionId, {
          goalAction: "pause",
        });
        return;
      }
      await this.start({
        ...input,
        content: `Continue pursuing this goal: ${goal.objective}\n\nReview the work and evidence so far. Do the next useful step. Finish only when verified.`,
        attachmentIds: [],
        executionMode: "goal",
      });
    } catch (error) {
      console.warn("[Goal continuation]", error);
      await this.conversations
        .update(input.sessionId, { goalAction: "pause" })
        .catch(() => undefined);
    }
  }

  async retryQueued(
    input: Omit<StartRunInput, "content" | "attachmentIds">,
  ): Promise<StartedRun> {
    if (
      this.registry.isStarting(input.sessionId) ||
      this.registry.hasActiveSession(input.sessionId)
    )
      throw new HostError(
        "CONFLICT",
        "run",
        "当前对话已有任务正在运行或启动",
        true,
      );
    await this.assertParentConversation(input.sessionId);
    return this.continuation.retry(input);
  }

  private async startReserved(
    input: StartRunInput,
    queued?: ChatMessage,
    token?: symbol,
    delegate = false,
    signal?: AbortSignal,
    authorize?: () => void,
    runIdOverride?: RunId,
  ): Promise<StartedRun> {
    this.assertNotUpdating();
    const prepareAt = performance.now();
    const {
      input: preparedInput,
      executionBinding: binding,
      runId,
      controller,
      messages,
      profile,
      workspacePath,
      delegateDurationMs,
      independentSource,
      releaseWorkspace,
    } = await this.starter.prepare(
      input,
      queued,
      delegate,
      signal,
      authorize,
      runIdOverride,
    );
    input = preparedInput;
    recordRunStartTiming({
      phase: "host.prepare.complete",
      sessionId: input.sessionId,
      runId,
      elapsedMs: Math.round(performance.now() - prepareAt),
    });
    if (binding)
      this.delegation.trackExecutor(
        binding.owner,
        input.projectId,
        input.sessionId,
        () =>
          this.executorAvailable?.(binding.reference, {
            projectId: input.projectId,
            sessionId: input.sessionId,
            runId,
            signal: controller.signal,
          }) ?? false,
      );
    if (independentSource)
      this.delegation.trackIndependent(
        independentSource.owner,
        independentSource.projectId,
        input.sessionId,
      );
    const abort = () => controller.abort(signal?.reason);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    const deadline = delegateDurationMs
      ? setTimeout(
          () =>
            controller.abort(
              Object.assign(new Error("子智能体超过最长运行时间"), {
                name: "SubagentDurationLimitError",
              }),
            ),
          delegateDurationMs,
        )
      : undefined;
    try {
      if (token) this.registry.release(input.sessionId, token);
      const execution = this.execution
        .execute(input, runId, messages, profile, controller, workspacePath)
        .catch(() => {
          // Storage can also fail while recording the failure. Preserve the checkpoint
          // and notify every projection without relying on the unavailable journal.
          try {
            this.events.notify({
              type: "run.failed",
              sessionId: input.sessionId,
              runId,
              message:
                "任务状态保存失败；已停止执行。请检查存储，重新打开对话后确认恢复状态。",
            });
          } catch {
            /* The window may already be closed. */
          }
        })
        .finally(() => {
          releaseWorkspace();
          if (deadline) clearTimeout(deadline);
          signal?.removeEventListener("abort", abort);
        });
      this.registry.trackExecution(runId, execution);
      return { runId };
    } catch (error) {
      releaseWorkspace();
      if (deadline) clearTimeout(deadline);
      signal?.removeEventListener("abort", abort);
      this.registry.deactivate(runId);
      throw error;
    }
  }

  cancel(runId: RunId): boolean {
    const pending = this.pendingPreparations.get(runId);
    if (pending && !pending.committing) {
      pending.controller.abort();
      return true;
    }
    return this.registry.cancel(runId);
  }

  async enqueue(input: EnqueueInput): Promise<void> {
    await this.assertParentConversation(input.sessionId);
    return this.queue.enqueue(input);
  }

  async steerQueued(input: {
    runId: RunId;
    sessionId: StartRunInput["sessionId"];
    projectId: string;
    messageId: string;
  }): Promise<void> {
    await this.assertParentConversation(input.sessionId);
    return this.queue.steer(input);
  }

  cancelAll(): void {
    for (const pending of this.pendingPreparations.values())
      pending.controller.abort();
    this.registry.cancelAll();
  }
  private async assertParentConversation(sessionId: SessionId): Promise<void> {
    const conversation = await this.conversations.get(sessionId);
    if (
      conversation?.delegateExecution &&
      !conversation.delegationSource &&
      (!conversation.scheduledSource ||
        !this.canStartScheduledRole(
          conversation.scheduledSource.owner,
          conversation.scheduledSource.projectId,
        ))
    )
      throw new HostError(
        "INVALID_STATE",
        "run",
        "Scheduled role execution is unavailable in this scope",
        false,
      );
    if (conversation?.delegationSource)
      throw new HostError(
        "INVALID_STATE",
        "run",
        "子智能体会话由主智能体管理，请返回父会话继续任务",
        false,
      );
  }

  cancelSession(sessionId: StartRunInput["sessionId"]): void {
    this.observations.cancelSession(sessionId);
    for (const pending of this.pendingPreparations.values())
      if (pending.sessionId === sessionId) pending.controller.abort();
    this.registry.cancelSession(sessionId);
  }
}
