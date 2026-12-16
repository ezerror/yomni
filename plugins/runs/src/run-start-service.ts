import { randomUUID } from "node:crypto";
import type {
  ChatMessage,
  RunId,
  StartRunInput,
  ConversationExecutionBinding,
  ToolContext,
} from "./domain";
import type { ConversationService } from "./conversation-service";
import type { ModelProfileService } from "./model-profile-service";
import type { RunCheckpointService } from "./run-checkpoint-service";
import type { RunInputService } from "./run-input-service";
import type { RunLiveState } from "./run-live-state";
import type { RunRegistry } from "./run-registry";
import { recordRunStartTiming } from "./run-start-timing";
import { RunHookDeniedError } from "./run-hook-denied-error";
import { HostError } from "./host-error";
import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import { launchedAgentApprovalMode, resumableRun } from "@yomni/contracts/conversation-workflow";
import { runContinuationInstruction } from "./run-continuation";

type ResolvedProfile = Awaited<ReturnType<ModelProfileService["resolve"]>>;

export function runAgentName(profile: ResolvedProfile, harness?: string): string | undefined {
  if (profile.connection?.kind === "agent")
    return profile.connection.adapterName ?? profile.name;
  return harness ? profile.harnesses?.find(({ id }) => id === harness)?.name : "Yomni";
}

export interface PreparedRunStart {
  readonly input: StartRunInput;
  readonly executionBinding?: ConversationExecutionBinding;
  readonly independentSource?: NonNullable<
    import("./domain").Conversation["scheduledSource"]
  >;
  readonly delegateDurationMs?: number;
  readonly runId: RunId;
  readonly messages: readonly ChatMessage[];
  readonly profile: ResolvedProfile;
  readonly controller: AbortController;
  readonly workspacePath?: string;
  readonly releaseWorkspace: () => void;
}

/** Confirms an authoritative run start before exposing it as active in memory. */
export class RunStartService {
  canRecoverToolWait?: () => boolean;
  private acquireWorkspace?: (
    input: StartRunInput,
    signal: AbortSignal,
  ) => Promise<import("./domain").WorkspaceLease>;
  setWorkspaceLease(
    acquire: NonNullable<RunStartService["acquireWorkspace"]>,
  ): void {
    this.acquireWorkspace = acquire;
  }
  constructor(
    private readonly conversations: Pick<
      ConversationService,
      "beginRun" | "recoverToolExecution" | "get"
    >,
    private readonly inputs: Pick<RunInputService, "prepare">,
    private readonly checkpoints: Pick<
      RunCheckpointService,
      "reconcileStart" | "reconcileTerminal" | "markStart" | "clearStart"
    >,
    private readonly registry: Pick<
      RunRegistry,
      "hasActiveSession" | "activate" | "deactivate"
    >,
    private readonly live: Pick<RunLiveState, "begin">,
    private readonly workspacePath: (
      projectId: string | undefined,
      sessionId: string,
      resourceId?: string,
    ) => string | undefined | Promise<string | undefined>,
    private readonly canStartIndependent: (
      owner: string,
      projectId: string | undefined,
    ) => boolean = () => false,
    private readonly executors?: {
      prepare(
        input: StartRunInput,
        stored: ConversationExecutionBinding | undefined,
        context: ToolContext,
      ): Promise<ConversationExecutionBinding | undefined>;
      available(
        binding: ConversationExecutionBinding,
        context: ToolContext,
      ): boolean;
    },
    private readonly beforePrompt?: (
      request: import("./domain").PromptHookRequest,
    ) => Promise<void>,
  ) {}

  async prepare(
    input: StartRunInput,
    queued?: ChatMessage,
    delegate = false,
    signal?: AbortSignal,
    authorize?: () => void,
    runIdOverride?: RunId,
  ): Promise<PreparedRunStart> {
    let stageAt = performance.now();
    const stage = (phase: string) => {
      recordRunStartTiming({
        phase,
        sessionId: input.sessionId,
        elapsedMs: Math.round(performance.now() - stageAt),
      });
      stageAt = performance.now();
    };
    signal?.throwIfAborted();
    authorize?.();
    const content = input.resumeRunId ? runContinuationInstruction : input.content.trim();
    let workspacePath =
      input.workspacePath ??
      (await this.workspacePath(
        input.projectId,
        input.sessionId,
        input.workspaceResource,
      ));
    stage("prepare.workspace");
    if (!content && !input.attachmentIds?.length)
      throw new Error("消息不能为空");
    if (this.registry.hasActiveSession(input.sessionId))
      throw new Error("当前对话已有任务仍在执行");
    await this.checkpoints.reconcileStart(input.sessionId, input.projectId);
    await this.checkpoints.reconcileTerminal(input.sessionId, input.projectId);
    stage("prepare.checkpoints");
    const current = await this.conversations.get(input.sessionId);
    if (
      input.resumeRunId &&
      (resumableRun(current)?.runId !== input.resumeRunId ||
        input.content.trim() ||
        input.attachmentIds?.length ||
        input.executionMode === "goal" ||
        input.contextMode ||
        queued)
    )
      throw new Error("The interrupted run can no longer be continued");
    // Continuing an interrupted turn must retain its original role and tool policy.
    if (input.resumeRunId) {
      if (input.turnExecutor) throw new Error("Cannot switch assistants while resuming");
      const previous = current?.messages.find(
        (message) => message.id === current.run?.startMessageId,
      )?.turnAgent;
      if (previous) input = { ...input, turnExecutor: previous.reference };
    }
    if (
      input.turnExecutor &&
      (!input.projectId || input.executor || current?.executionBinding ||
        current?.delegateExecution || current?.delegationSource || current?.scheduledSource ||
        current?.sideConversation || current?.hidden || delegate || input.contextMode ||
        input.executionMode === "goal" || (queued && !queued.setupActivity))
    )
      throw new Error("Select a single assistant in an ordinary project chat");
    if (current?.workspaceBinding)
      workspacePath = await this.workspacePath(
        input.projectId,
        input.sessionId,
      );
    stage("prepare.conversation.read");
    let executionBinding: ConversationExecutionBinding | undefined;
    const executorContext: ToolContext = {
      ...(input.projectId ? { projectId: input.projectId } : {}),
      sessionId: input.sessionId,
      runId: "",
      signal: signal ?? new AbortController().signal,
      ...(workspacePath ? { workspacePath } : {}),
    };
    if (input.turnExecutor || input.executor || current?.executionBinding) {
      if (
        input.executor &&
        !current?.executionBinding &&
        current?.messages.some(
          (message) =>
            message.id !== queued?.id ||
            message.role !== "user" ||
            !message.setupActivity ||
            message.setupActivity.runId !== runIdOverride,
        )
      )
        throw new Error("请新建会话后选择智能体");
      if (!this.executors) throw new Error("智能体目录暂不可用，请稍后重试");
      executionBinding = await this.executors.prepare(
        input,
        current?.executionBinding,
        executorContext,
      );
      if (input.turnExecutor && executionBinding?.kind !== "agent")
        throw new Error("Choose an available assistant for this turn");
      if (executionBinding)
        input = { ...input, selection: executionBinding.execution.selection };
    }
    if (
      current?.delegateExecution &&
      !current.delegationSource &&
      !current.scheduledSource
    )
      throw new Error("Role task conversation has no valid host-bound source");
    const independentSource =
      current?.delegateExecution && !current.delegationSource
        ? current.scheduledSource
        : undefined;
    const checkAuthorization = () => {
      authorize?.();
      if (
        executionBinding &&
        !this.executors?.available(executionBinding, executorContext)
      )
        throw new Error("智能体来源已停用，请启用插件后继续");
      if (
        independentSource &&
        (current?.projectId !== input.projectId ||
          !this.canStartIndependent(
            independentSource.owner,
            independentSource.projectId,
          ))
      )
        throw new Error(
          "Scheduled role execution is unavailable in this scope",
        );
    };
    checkAuthorization();
    if (!delegate && current?.delegationSource)
      throw new Error("子智能体会话由主智能体管理，请返回父会话继续任务");
    if (
      current?.delegateExecution &&
      (input.selection.profileId !==
        current.delegateExecution.selection.profileId ||
        input.selection.model !== current.delegateExecution.selection.model ||
        input.selection.harness !== current.delegateExecution.selection.harness ||
        input.selection.reasoningEffort !==
          current.delegateExecution.selection.reasoningEffort ||
        input.selection.fastMode !== current.delegateExecution.selection.fastMode ||
        input.selection.cliReasoning !==
          current.delegateExecution.selection.cliReasoning)
    )
      throw new Error(
        "Role model selection differs from its persisted execution snapshot",
      );
    const { profile, attachments } = await this.inputs.prepare(input);
    stage("prepare.inputs");
    const turnBinding = input.turnExecutor ? executionBinding : undefined;
    if (turnBinding && (profile.connection?.kind === "agent" ||
        profile.harnesses?.some((harness) => harness.id === input.selection.harness && harness.protocol)))
      throw new Error("Choose a model that supports assistant roles");
    const approvalMode = launchedAgentApprovalMode(current?.launchApproval, profile);
    if (
      input.workspaceGuard === "allow" &&
      profile.connection?.kind !== "agent"
    )
      throw new Error("Direct workspace execution requires an Agent model");
    if (input.contextMode !== undefined && input.contextMode !== "compiled")
      throw new Error("Invalid run context mode");
    if (
      input.contextInput !== undefined &&
      (input.contextMode !== "compiled" ||
        typeof input.contextInput !== "string" ||
        !(
          content === input.contextInput.trim() ||
          content.startsWith(input.contextInput.trim() + "\n\n")
        ))
    )
      throw new Error("Invalid compiled context original input");
    if (
      (input.contextMode === "compiled" ||
        queued?.contextMode === "compiled") &&
      profile.connection?.kind === "agent"
    )
      throw new Error(
        "External Agent connections cannot enforce compiled context boundaries",
      );
    if (current?.delegateExecution && profile.connection?.kind === "agent")
      throw new Error(
        "External Agent connections cannot enforce role restrictions",
      );
    await this.conversations.recoverToolExecution(
      input.sessionId,
      input.projectId,
    );
    stage("prepare.tool.recovery");

    const runId = runIdOverride ?? (randomUUID() as RunId);
    const controller = new AbortController();
    const now = new Date().toISOString();
    signal?.throwIfAborted();
    checkAuthorization();
    if (this.beforePrompt) {
      try {
        await this.beforePrompt({
          ...(input.projectId ? { projectId: input.projectId } : {}),
          sessionId: input.sessionId,
          runId,
          content,
          queued: !!queued,
          ...(workspacePath ? { workspacePath } : {}),
          signal: AbortSignal.any([
            controller.signal,
            ...(signal ? [signal] : []),
          ]),
        });
      } catch (error) {
        signal?.throwIfAborted();
        controller.signal.throwIfAborted();
        if (error instanceof RunHookDeniedError)
          throw new HostError("CONFLICT", "run-hook", error.message, false);
        console.warn("[RunStartService] prompt hook failed", error);
        throw new HostError(
          "CONFLICT",
          "run-hook",
          "消息钩子检查失败，请检查钩子设置后重试。",
          true,
          error,
        );
      }
    }
    signal?.throwIfAborted();
    checkAuthorization();
    const workspaceLease = await this.acquireWorkspace?.(
      input,
      signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
    );
    const workspaceRevoked = () =>
      controller.abort(workspaceLease?.signal.reason);
    const releaseWorkspace = () => {
      workspaceLease?.signal.removeEventListener("abort", workspaceRevoked);
      workspaceLease?.release();
    };
    if (workspaceLease) {
      workspaceLease.signal.addEventListener("abort", workspaceRevoked, {
        once: true,
      });
      if (workspaceLease.signal.aborted) workspaceRevoked();
    }
    try {
      signal?.throwIfAborted();
      controller.signal.throwIfAborted();
      workspaceLease?.assertActive();
      if (workspaceLease && workspacePath !== workspaceLease.path)
        throw new Error(
          "Workspace changed before run startup; retry with the current workspace",
        );
    } catch (error) {
      releaseWorkspace();
      throw error;
    }
    this.checkpoints.markStart(input.sessionId, input.projectId, runId);
    const message: ChatMessage = queued
      ? {
          ...queued,
          ...(input.executionMode
            ? { executionMode: input.executionMode }
            : {}),
        }
      : {
          id: randomUUID(),
          ...(input.resumeRunId
            ? { role: "system", content: "", continuationOf: input.resumeRunId }
            : { role: "user", content }),
          createdAt: now,
          ...(input.executionMode
            ? { executionMode: input.executionMode }
            : {}),
          ...(input.contextMode ? { contextMode: input.contextMode } : {}),
          ...(input.contextInput !== undefined
            ? { contextInput: input.contextInput.trim() }
            : {}),
          ...(attachments.length ? { attachments } : {}),
        };
    let conversation;
    const recoverableLocalRun =
      this.canRecoverToolWait?.() &&
      !delegate && !executionBinding && !current?.delegationSource &&
      !current?.delegateExecution && !current?.scheduledSource &&
      !current?.sideConversation && !input.contextMode && !input.workspaceGuard &&
      !input.toolRestrictions && input.executionMode !== "goal" &&
      !input.selection.harness && profile.connection?.kind !== "agent" &&
      !isRemotePath(workspacePath);
    const agentName = runAgentName(profile, input.selection.harness);
    try {
      conversation = await this.conversations.beginRun(
        input.sessionId,
        input.projectId,
        turnBinding
          ? { ...message, turnAgent: { reference: turnBinding.reference, name: turnBinding.name } }
          : message,
        {
          version: 1,
          runId,
          startMessageId: message.id,
          model: input.selection.model,
          ...(approvalMode
            ? { launchApproval: { profileId: profile.id, mode: approvalMode } }
            : {}),
          ...(recoverableLocalRun
            ? {
                recoverableInvocation: {
                  selection: { ...input.selection },
                  ...(input.projectId ? { projectId: input.projectId } : {}),
                  ...(workspacePath ? { workspacePath } : {}),
                },
              }
            : {}),
          ...(agentName ? { agentName } : {}),
          status: "starting",
          phase: "model",
          startedAt: now,
          updatedAt: now,
        },
        queued?.id,
        current?.workspaceBinding?.resourceId ?? null,
        turnBinding ? undefined : executionBinding,
      );
      stage("prepare.conversation.begin");
    } catch (error) {
      releaseWorkspace();
      // Retain the exact start identity until storage can verify the write.
      await this.checkpoints
        .reconcileStart(input.sessionId, input.projectId)
        .catch(() => undefined);
      throw error;
    }
    let activated = false;
    try {
      this.registry.activate(runId, {
        ...(turnBinding ? { turnBinding } : {}),
        selection: { ...input.selection },
        external: profile.connection?.kind === "agent" ||
          !!profile.harnesses?.some((harness) => harness.id === input.selection.harness && harness.protocol),
        profileId: input.selection.profileId,
        model: input.selection.model,
        sessionId: input.sessionId,
        ...(input.projectId ? { projectId: input.projectId } : {}),
        acceptingInput: true,
        controller,
      });
      activated = true;
      signal?.throwIfAborted();
      checkAuthorization();
      controller.signal.throwIfAborted();
      // Deletion may have completed while the first message was being persisted.
      if (!(await this.conversations.get(input.sessionId)))
        throw new Error("对话已删除");
      stage("prepare.activation");
      signal?.throwIfAborted();
      checkAuthorization();
      controller.signal.throwIfAborted();
      this.live.begin({
        ...conversation.run!,
        // Only an activated run can acknowledge the sender. A "starting"
        // record alone can still be rolled back before dispatch.
        ...(input.submissionId ? { submissionId: input.submissionId } : {}),
        ...(input.projectId ? { projectId: input.projectId } : {}),
        sessionId: input.sessionId,
      });
      this.checkpoints.clearStart(input.sessionId, runId);
      const duration = (executionBinding?.execution ?? conversation.delegateExecution)?.limits.maxDurationMs;
      const pendingInputIds = new Set(conversation.pendingInputs?.map(({ id }) => id));
      return {
        input,
        ...(executionBinding ? { executionBinding } : {}),
        ...(independentSource ? { independentSource } : {}),
        ...(duration ? { delegateDurationMs: duration } : {}),
        runId,
        messages: conversation.messages
          .filter((message) => !pendingInputIds.has(message.id))
          .map(({ setupActivity: _presentation, ...message }) => message),
        profile,
        controller,
        releaseWorkspace,
        ...(workspacePath ? { workspacePath } : {}),
      };
    } catch (error) {
      releaseWorkspace();
      if (activated) this.registry.deactivate(runId);
      // beginRun is durable but execution never started. Keep the exact run
      // identity pending if storage cannot confirm its reconciliation.
      await this.checkpoints
        .reconcileStart(input.sessionId, input.projectId)
        .catch(() => undefined);
      throw error;
    }
  }
}
