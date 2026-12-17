import { prepareConversationExecution } from "./conversation-execution";
import { SCHEDULED_ROLE_START_REJECTED } from "@yomni/contracts";
import { directReports, reportingManagers } from "./team-reporting";
import {
  matchesToolWait,
  type PersistedToolWait,
  type RunSessionSnapshot,
} from "@yomni/contracts/run-state";
import { TOOL_WAIT_RECOVERY_ERROR } from "./parked-tool-turn";
import type { AgentRuntimeFactory } from "./domain";
import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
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
} from "./domain";
import type { RunToolExecutors as ToolExecutor } from "./run-tool-executors";
import { SessionEventJournal } from "@yomni/plugin-sdk/session-event-journal";
import type { ConversationService } from "./conversation-service";
import type { ModelProfileService } from "./model-profile-service";
import { RunLiveState } from "./run-live-state";
import { RunInputService } from "./run-input-service";
import { RunObservationService } from "./run-observation-service";
import {
  RunCheckpointService,
  TerminalPersistenceError,
} from "./run-checkpoint-service";
import {
  RunPersistence,
  RunStepPersistenceError,
  runSaveMessage,
  type RunDiagnostics,
} from "./run-persistence";
import { RunTerminalCommitter } from "./run-terminal-committer";
import {
  CommittedRunJournalError,
  RunEventPublisher,
} from "./run-event-publisher";
import { RunQueueContinuation } from "./run-queue-continuation";
import { RunQueuedInterruption } from "./run-queued-interruption";
import { RunStartService } from "./run-start-service";
import { runContinuationInstruction } from "./run-continuation";
import { RunExecutionService } from "./run-execution-service";
import { SessionInputQueue, type EnqueueInput } from "./session-input-queue";
import { SessionSchedulingService } from "./session-scheduling-service";
import { RunRegistry } from "./run-registry";
import { DelegationService } from "./delegation-service";
import { HostError } from "./host-error";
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
    reference: import("./domain").ConversationExecutorRef,
    context: import("./domain").ToolContext,
  ) => boolean;
  private updatingApplication = false;
  private closing = false;
  private readonly shutdown = new AbortController();
  private acquireWorkspace?: Parameters<RunStartService["setWorkspaceLease"]>[0];
  private readonly runLaunchContexts = new Map<
    RunId,
    <T>(operation: () => T) => T
  >();
  private readonly preparationTasks = new Set<Promise<void>>();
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
    if (this.closing)
      throw new Error(
        "Runs are stopping; enable the runs provider before starting another task",
      );
    if (this.updatingApplication)
      throw new Error("Application update installation is in progress");
  }
  readonly delegation: DelegationService;
  private readonly runInputs: RunInputService;
  private readonly observations: RunObservationService;
  private readonly checkpoints: RunCheckpointService;
  private readonly persistence: RunPersistence;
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
      context: import("./domain").ToolContext,
    ): Promise<
      { id: string; title: string; completedTitle: string } | undefined
    >;
    prepare(
      id: string,
      context: import("./domain").ToolContext,
      report: (update: { label: string; detail?: string }) => Promise<void>,
    ): Promise<{ resourceId: string; path: string }>;
    bind(
      projectId: string | undefined,
      sessionId: string,
      resource: { resourceId: string; path: string },
    ): Promise<void>;
  };
  private readonly pendingPreparations = new Map<
    RunId,
    {
      sessionId: SessionId;
      projectId?: string;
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
    ) => Promise<import("./domain").WorkspaceLease>,
  ): void {
    this.acquireWorkspace = acquire;
    this.starter.setWorkspaceLease(acquire);
  }

  preserveToolWaits(
    read: (id: SessionId) => Promise<RunSessionSnapshot | null>,
    canRecover: () => boolean,
  ): void {
    this.starter.canRecoverToolWait = canRecover;
    this.execution.preserveWaitOnShutdown = async (id, signal) => {
      if (
        !this.shutdown.signal.aborted ||
        signal.reason !== this.shutdown.signal.reason
      )
        return false;
      const state = await read(id);
      const wait = state?.data.toolWait;
      return Boolean(
        state && wait && wait.decision?.type !== "allow" &&
        matchesToolWait(state.data, wait),
      );
    };
  }

  async reopenToolWait(
    state: RunSessionSnapshot,
    lookup: () => Promise<RunSessionSnapshot | null>,
    available: (wait: PersistedToolWait) => boolean,
  ): Promise<void> {
    const { run, toolExecution, toolWait: wait } = state.data;
    if (
      !run?.recoverableInvocation || !wait || !toolExecution ||
      !matchesToolWait(state.data, wait)
    )
      return;
    const sessionId = state.sessionId as SessionId;
    if (this.registry.hasActiveSession(sessionId)) return;
    const token = this.registry.reserve(
      sessionId,
      "restoring a pending tool decision",
    );
    if (!token) return;
    let releaseWorkspace: (() => void) | undefined;
    const controller = new AbortController();
    const closed = () => controller.abort(this.shutdown.signal.reason);
    try {
      const current = await this.conversations.get(sessionId);
      const { selection, projectId, workspacePath } = run.recoverableInvocation;
      if (
        !current || current.run?.runId !== run.runId ||
        current.run.status !== "running" || current.projectId !== projectId
      )
        return;
      if (
        (await this.workspacePath(projectId, sessionId)) !== workspacePath ||
        wait.decision?.type === "allow" || (!wait.decision && !available(wait))
      )
        throw new Error(TOOL_WAIT_RECOVERY_ERROR);
      const start = current.messages.find(
        (message) => message.id === run.startMessageId,
      );
      if (!start || current.toolExecution?.assistant.id !== toolExecution.assistant.id)
        throw new Error(TOOL_WAIT_RECOVERY_ERROR);
      const input: StartRunInput = {
        sessionId,
        selection,
        content: start.continuationOf ? runContinuationInstruction : start.content,
        ...(start.continuationOf ? { resumeRunId: start.continuationOf } : {}),
        ...(projectId ? { projectId } : {}),
      };
      const { profile } = await this.runInputs.prepare(input);
      if (profile.connection?.kind === "agent" || selection.harness)
        throw new Error(TOOL_WAIT_RECOVERY_ERROR);
      this.shutdown.signal.throwIfAborted();
      this.shutdown.signal.addEventListener("abort", closed, { once: true });
      let workspace: import("./domain").WorkspaceLease | undefined;
      const revoked = () => controller.abort(workspace?.signal.reason);
      releaseWorkspace = () => {
        this.shutdown.signal.removeEventListener("abort", closed);
        workspace?.signal.removeEventListener("abort", revoked);
        workspace?.release();
      };
      workspace = await this.acquireWorkspace?.(input, controller.signal);
      workspace?.assertActive();
      if (workspace && workspace.path !== workspacePath)
        throw new Error(TOOL_WAIT_RECOVERY_ERROR);
      workspace?.signal.addEventListener("abort", revoked, { once: true });
      if (workspace?.signal.aborted) revoked();
      controller.signal.throwIfAborted();
      const latest = await lookup();
      const currentWait = latest?.data.toolWait;
      if (
        !latest || !currentWait ||
        currentWait.fingerprint !== wait.fingerprint ||
        currentWait.source !== wait.source ||
        currentWait.toolOwner !== wait.toolOwner ||
        currentWait.decision?.type !== wait.decision?.type ||
        !matchesToolWait(latest.data, currentWait)
      )
        throw new Error(TOOL_WAIT_RECOVERY_ERROR);
      this.registry.activate(run.runId, {
        selection,
        profileId: selection.profileId,
        model: selection.model,
        external: false,
        sessionId,
        projectId,
        controller,
        acceptingInput: true,
      });
      this.live.begin({
        ...run,
        sessionId,
        ...(projectId ? { projectId } : {}),
        toolCalls: toolExecution.assistant.toolCalls!.map((call) => ({
          ...call,
          executionOrigin: "yomni-plugin",
        })),
        toolResults: toolExecution.results,
        awaitingInput: wait.decision ? [] : [wait.callId],
      });
      this.events.notify({ type: "run.started", sessionId, runId: run.runId });
      const close = releaseWorkspace;
      const execution = this.launchOwned(() =>
        this.persistence.within(sessionId, () => this.execution.execute(
          input, run.runId, current.messages, profile, controller, workspacePath,
          { state: latest, lookup, tools: this.executor },
        )),
      )
        .catch((error: unknown) =>
          this.executionFailed(sessionId, run.runId, error),
        )
        .finally(close);
      this.registry.trackExecution(run.runId, execution);
      releaseWorkspace = undefined;
    } catch {
      if (!this.shutdown.signal.aborted) {
        await this.conversations.updateRun(sessionId, run.runId, {
          status: "interrupted",
          updatedAt: new Date().toISOString(),
          error: TOOL_WAIT_RECOVERY_ERROR,
        });
      }
    } finally {
      this.registry.release(sessionId, token);
      releaseWorkspace?.();
    }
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
  /** Reserve every affected conversation synchronously before asynchronous task resource changes. */
  async withIdleSessions<T>(
    sessionIds: readonly SessionId[],
    operation: () => Promise<T>,
  ): Promise<T> {
    const reservations: [SessionId, symbol][] = [];
    try {
      for (const id of new Set(sessionIds)) {
        if (this.isSessionBusy(id))
          throw new Error("Stop every task run before changing its workspace");
        const token = this.registry.reserve(id, "changing task workspace");
        if (!token) throw new Error("Task conversation is already changing");
        reservations.push([id, token]);
      }
      for (const [id] of reservations) {
        const current = await this.conversations.get(id);
        if (
          !current ||
          current.deletedAt ||
          (current.run &&
            !["completed", "cancelled", "failed", "interrupted"].includes(
              current.run.status,
            ))
        )
          throw new Error(
            "Stop and verify every task run before changing its workspace",
          );
      }
      return await operation();
    } finally {
      for (const [id, token] of reservations) this.registry.release(id, token);
    }
  }
  identity(
    runId: RunId,
    sessionId?: string,
  ): { sessionId: SessionId; projectId?: string } | undefined {
    const current =
      this.registry.get(runId) ?? this.pendingPreparations.get(runId);
    if (current)
      return {
        sessionId: current.sessionId,
        ...(current.projectId ? { projectId: current.projectId } : {}),
      };
    const snapshot = sessionId ? this.live.read(sessionId, runId) : undefined;
    return snapshot
      ? {
          sessionId: snapshot.sessionId,
          ...(snapshot.projectId ? { projectId: snapshot.projectId } : {}),
        }
      : undefined;
  }
  async bindScheduledSource(
    sessionId: SessionId,
    source: NonNullable<import("./domain").Conversation["scheduledSource"]>,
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
      if (this.registry.hasActiveSession(sessionId))
        throw new Error("Stop the current run before changing its task source");
      await this.conversations.setScheduledSource(sessionId, source);
    } finally {
      this.registry.release(sessionId, token);
    }
  }
  async inspectScheduledTarget(
    target: import("./domain").ScheduledRunTarget,
    runId?: string,
    owner?: string,
  ): ReturnType<import("./domain").PluginSchedulingApi["inspect"]> {
    return this.scheduling.inspect(target, runId, owner);
  }
  stopScheduledRun(
    owner: string,
    target: import("./domain").ScheduledRunTarget,
    runId: string,
  ): Promise<void> {
    return this.scheduling.stop(target, runId, owner);
  }
  scheduledRunResult(
    owner: string,
    target: import("./domain").ScheduledRunTarget,
    runId: string,
  ): Promise<import("./domain").ScheduledRunResult> {
    return this.scheduling.result(target, runId, owner);
  }
  scheduledRunSnapshot(
    owner: string,
    target: import("./domain").ScheduledRunTarget,
    runId: string,
  ): Promise<import("./domain").ScheduledRunSnapshot> {
    return this.scheduling.snapshot(target, runId, owner);
  }
  scheduledTaskWorkspace(
    owner: string,
    target: import("./domain").ScheduledRunTarget,
  ): Promise<import("./domain").ScheduledTaskWorkspace | undefined> {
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
    const scope = target.authorizationProjectId ?? target.projectId;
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
          ...(target.projectId ? { projectId: target.projectId } : {}),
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
    targetInput: import("./domain").ScheduledRunTarget,
    roleInput: import("./domain").DelegateDefinition,
    prompt: string,
    signal: AbortSignal,
    optionsInput?: import("./domain").ScheduledRoleOptions,
  ): Promise<StartedRun> {
    const target = structuredClone(targetInput);
    let role = structuredClone(roleInput);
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
          options.context !== undefined))
    )
      throw new Error("Invalid compiled role context");
    const scope = target.authorizationProjectId ?? target.projectId;
    const sessionId = target.sessionId as SessionId;
    const authorize = () => {
      signal.throwIfAborted();
      if (!this.canStartScheduledRole(owner, scope))
        throw new Error(
          "Scheduled role execution is unavailable in this scope",
        );
    };
    authorize();
    if (typeof prompt !== "string" || !prompt.trim())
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
    let preflight = false;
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
      // Having verified the exact owner and a fresh session under its reservation, all
      // failures before startReserved are a definite refusal of this launch.
      preflight = true;
      if (options?.teamSessionId !== undefined) {
        const parent = typeof options.teamSessionId === "string" && options.teamSessionId
          ? await this.conversations.get(options.teamSessionId as SessionId) : undefined;
        const team = parent?.executionBinding;
        if (!parent || parent.archived || parent.deletedAt || parent.delegationSource || parent.delegateExecution ||
          parent.projectId !== target.projectId || !team || team.owner !== owner || team.kind !== "team" ||
          scope !== target.projectId || options.nativeExecution)
          throw new Error("The local team is unavailable for this worker.");
        const member = directReports(team.members, reportingManagers(team, team.reference.id)).find((item) => item.id === role?.id);
        if (!member || !Array.isArray(member.tools)) throw new Error("Choose a direct report of the local team.");
        role = { ...member, selection: member.selection ?? team.execution.selection };
      }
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
          typeof role.prompt !== "string"
        )
          throw new Error(
            "Native execution requires an unrestricted native worktree task",
          );
        const input: StartRunInput = {
          ...(target.projectId ? { projectId: target.projectId } : {}),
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
        preflight = false;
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
          ...(target.projectId ? { projectId: target.projectId } : {}),
          sessionId,
          runId: "",
          signal,
          ...(workspacePath ? { workspacePath } : {}),
        },
        { owner, ...(options ? { tools: options.workflowTools } : {}), ...(options?.teamSessionId ? { frozenTeamMember: true } : {}) },
      );
      const input: StartRunInput = {
        ...(target.projectId ? { projectId: target.projectId } : {}),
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
        preflight = false;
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
    } catch (error) {
      if (preflight && options?.teamSessionId)
        throw new Error(`${SCHEDULED_ROLE_START_REJECTED}: ${error instanceof Error ? error.message : "Role preparation failed."}`, { cause: error });
      throw error;
    } finally {
      this.registry.release(sessionId, token);
    }
  }
  async continueScheduledRole(
    owner: string,
    targetInput: import("./domain").ScheduledRunTarget,
    previousRunId: string,
    prompt: string,
    signal: AbortSignal,
  ): Promise<StartedRun> {
    const target = structuredClone(targetInput);
    const sessionId = target.sessionId as SessionId;
    const scope = target.authorizationProjectId ?? target.projectId;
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
      !prompt.trim()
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
        ...(target.projectId ? { projectId: target.projectId } : {}),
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
    context: import("./domain").ToolContext,
  ): import("./domain").ScheduledRunTarget {
    return this.scheduling.capture(context);
  }
  async deleteSession(
    sessionId: SessionId,
    forgetDerivedData = false,
  ): Promise<void> {
    try {
      await this.conversations.delete(sessionId, {
        owners: [],
        forgetDerivedData,
      });
    } finally {
      if (!(await this.conversations.get(sessionId)))
        this.cancelSession(sessionId);
    }
  }
  async requestObservation(
    owner: string,
    context: import("./domain").ToolContext,
    selection: import("./domain").ModelSelection,
    deliver: (
      event: import("./domain").CompletedRunObservation,
      generate: import("./domain").ObservationGenerator,
      signal: AbortSignal,
    ) => Promise<"done" | "retry">,
  ): Promise<void> {
    return this.observations.request(owner, context, selection, deliver);
  }
  set observationSchedule(
    callback: (
      items: readonly {
        projectId?: string | undefined;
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
    await this.observations.close();
  }
  async deleteMessageTurn(
    sessionId: SessionId,
    projectId: string | undefined,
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
      projectId: string | undefined,
      sessionId: string,
      resourceId?: string,
    ) => string | undefined | Promise<string | undefined> = () => undefined,
    private readonly attachments?: RunAttachmentPort,
    private readonly collectContext?: import("./domain").AgentRuntimeDependencies["collectContext"],
    private readonly collectPromptSections?: import("./domain").AgentRuntimeDependencies["collectPromptSections"],
    private readonly observeRun?: (
      event: import("./domain").CompletedRunObservation,
      generate: import("./domain").ObservationGenerator,
      signal?: AbortSignal,
    ) => Promise<void | "done" | "retry">,
    private readonly createAgent: AgentRuntimeFactory = () => {
      throw new Error(
        "AGENT_UNAVAILABLE: configure an enabled Agent runtime provider",
      );
    },
    beginChanges?: import("./domain").BeginRunChanges,
    canDelegate: (
      owner: string,
      projectId: string | undefined,
    ) => boolean = () => false,
    private readonly canStartScheduledRole: (
      owner: string,
      projectId: string | undefined,
    ) => boolean = () => false,
    private readonly runHooks?: {
      beforePrompt(
        request: import("./domain").PromptHookRequest,
      ): Promise<void>;
      runFinished(
        event: import("./domain").RunFinishedHookEvent,
      ): Promise<void>;
    },
    private readonly launchOwned: <T>(operation: () => T) => T = (operation) =>
      operation(),
    approvalPending?: (target: import("./domain").ScheduledRunTarget, runId: string) => Promise<boolean>,
    onQueueJournalFailure?: (cause: unknown) => void,
    naming?: import("./conversation-naming").ConversationNaming,
    recordDiagnostic?: RunDiagnostics,
  ) {
    this.delegation = new DelegationService(
      conversations,
      this.registry,
      executor,
      models,
      (input, parentRunId) => this.startDelegate(input, parentRunId),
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
      approvalPending,
    );
    this.queue = new SessionInputQueue(
      conversations,
      this.runInputs,
      (runId) => this.registry.get(runId),
      (event) => this.events.publish(event),
      (event) => this.events.notify(event),
      onQueueJournalFailure,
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
    this.persistence = new RunPersistence(recordDiagnostic);
    this.checkpoints = new RunCheckpointService(
      conversations,
      this.persistence,
    );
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
      naming,
      this.persistence,
      attachments?.uploadMany,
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
      // Resolving the default workspace can persist a binding for an unbound draft.
      // Read the conversation first so that binding does not skip preparation.
      const current =
        this.workspacePreparation || input.workspacePath
          ? await this.conversations.get(input.sessionId)
          : null;
      const workspacePath =
        input.workspacePath && !current?.workspaceBinding
          ? input.workspacePath
          : await this.workspacePath(
              input.projectId,
              input.sessionId,
              current?.workspaceBinding ? undefined : input.workspaceResource,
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
        !input.workspaceResource &&
        !input.contextMode &&
        !input.workspaceGuard
      ) {
        const context: import("./domain").ToolContext = {
          ...(input.projectId ? { projectId: input.projectId } : {}),
          sessionId: input.sessionId,
          runId: randomUUID(),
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
    context: import("./domain").ToolContext,
  ): Promise<StartedRun> {
    const { attachments } = await this.runInputs.prepare(input);
    // The workspace provider grants preparation for the same run that planned it.
    const runId = context.runId as RunId;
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
      ...(input.projectId ? { projectId: input.projectId } : {}),
      controller,
      fallback: false,
      committing: false,
    });
    const task = this.launchOwned(
      () =>
        new Promise<void>((resolve, reject) =>
          setImmediate(() => {
            this.finishWorkspacePreparation(
              input,
              runId,
              message,
              plan.id,
              context,
            ).then(resolve, reject);
          }),
        ),
    );
    this.preparationTasks.add(task);
    void task.then(
      () => this.preparationTasks.delete(task),
      (error) => {
        this.preparationTasks.delete(task);
        console.warn("Workspace preparation could not settle", error);
      },
    );
    return { runId };
  }

  private async finishWorkspacePreparation(
    input: StartRunInput,
    runId: RunId,
    message: ChatMessage,
    providerId: string,
    context: import("./domain").ToolContext,
  ): Promise<void> {
    const pending = this.pendingPreparations.get(runId);
    if (!pending || !this.workspacePreparation) return;
    const update = (
      status: NonNullable<ChatMessage["setupActivity"]>["status"],
      label: string,
      detail?: string,
    ) =>
      (async () => {
        for (;;) {
          const current = await this.conversations.get(input.sessionId);
          const activity = current?.messages.find(
            (item) => item.id === message.id,
          )?.setupActivity;
          if (!current || !activity) return;
          if (current.recordRevision === undefined)
            throw new Error("Conversation revision unavailable");
          try {
            await this.conversations.updateSetupActivity(
              input.sessionId,
              input.projectId,
              message.id,
              {
                ...activity,
                status,
                steps: [
                  ...(activity.steps.at(-1)?.label === label
                    ? activity.steps.slice(0, -1)
                    : activity.steps),
                  { label, ...(detail ? { detail } : {}) },
                ].slice(-20),
              },
              current.recordRevision,
            );
            return;
          } catch (error) {
            const changed = await this.conversations.get(input.sessionId);
            if (!changed || changed.recordRevision === current.recordRevision)
              throw error;
          }
        }
      })();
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
  ): Promise<import("./domain").Conversation["goal"]> {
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
    goal: import("./domain").Conversation["goal"],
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

  private async startDelegate(input: StartRunInput, parentRunId: RunId) {
    const launch = this.runLaunchContexts.get(parentRunId);
    const parent = this.registry.get(parentRunId);
    if (!launch || !parent?.acceptingInput || parent.controller.signal.aborted)
      throw new Error("The parent run is no longer available for delegation");
    return launch(async () => {
      const token = this.registry.reserve(input.sessionId, "starting subagent");
      if (!token) throw new Error("Subagent is already starting");
      try {
        return await this.startReserved(
          input,
          undefined,
          token,
          true,
          parent.controller.signal,
        );
      } finally {
        this.registry.release(input.sessionId, token);
      }
    });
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
    signal = AbortSignal.any([
      this.shutdown.signal,
      ...(signal ? [signal] : []),
    ]);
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
            ...(input.projectId ? { projectId: input.projectId } : {}),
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
      const execution = this.launchOwned(() => {
        // Child runs inherit this run's policy. The active handoff call only
        // authorizes delegation and does not define the child's tool budget.
        this.runLaunchContexts.set(runId, AsyncLocalStorage.snapshot());
        return this.persistence.within(input.sessionId, () =>
          this.execution.execute(input, runId, messages, profile, controller, workspacePath),
        )
          .catch((error: unknown) =>
            this.executionFailed(input.sessionId, runId, error),
          )
          .finally(() => {
            this.runLaunchContexts.delete(runId);
            releaseWorkspace();
            if (deadline) clearTimeout(deadline);
            signal?.removeEventListener("abort", abort);
          });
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

  private executionFailed(sessionId: SessionId, runId: RunId, error: unknown) {
    // The result is already durable. A journal fault must not replace it.
    if (error instanceof CommittedRunJournalError) {
      this.persistence.failure("run.journal.committed", error.cause);
      return;
    }
    const pending =
      error instanceof TerminalPersistenceError ||
      error instanceof RunStepPersistenceError;
    if (!pending) this.persistence.failure("run.finalize", error);
    this.events.notify({
      type: "run.failed",
      sessionId,
      runId,
      message: pending ? runSaveMessage(error.cause) : "Run failed",
    });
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
    projectId: string | undefined;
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

  quiesce(): void {
    this.closing = true;
    this.events.quiesce();
    this.shutdown.abort();
    for (const pending of this.pendingPreparations.values())
      pending.controller.abort(this.shutdown.signal.reason);
    this.registry.cancelAll(this.shutdown.signal.reason);
  }
  async close(): Promise<void> {
    this.quiesce();
    const results = await Promise.allSettled([
      this.closeObservationReplay(),
      (async () => {
        while (this.preparationTasks.size)
          await Promise.allSettled([...this.preparationTasks]);
        await this.registry.settle();
        await Promise.all([this.events.flush(), this.checkpoints.flush()]);
        this.execution.assertCleaned();
      })(),
    ]);
    const failures = results
      .filter(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected",
      )
      .map((result) => result.reason);
    if (failures.length)
      throw new AggregateError(
        failures,
        "Run shutdown could not complete its durable cleanup",
      );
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
