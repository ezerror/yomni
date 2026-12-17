import { existsSync } from "node:fs";
import { RunContinuations } from "./run-continuations";
import { RunSubmissions } from "./run-submissions";
import { runDiagnostics } from "./run-diagnostics";
import { DiagnosticsClient } from "@yomni/plugin-sdk";
import { BackgroundModelsClient } from "@yomni/plugin-sdk/background-models";
import { ConversationNaming } from "./conversation-naming";
import { workspaceServices } from "@yomni/plugin-sdk/workspace-services";
import { AsyncLocalStorage, AsyncResource } from "node:async_hooks";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type {
  AgentEvent,
  AgentRuntimeDependencies,
  AgentRunInvocation,
  RunChangesSummary,
  WorkspaceResource,
} from "@yomni/contracts";
import {
  ConversationRunBridge,
  RUN_EXECUTE,
  RUN_OBSERVE,
  RUN_RESPOND,
} from "./conversation-input";
import { conversationInputServices } from "./conversation-input-services";
import { AGENT_RUNTIME_CONTRACT, reportedModelConnectionError } from "@yomni/contracts";
import type {
  PluginModule,
  PluginPermissionDefinition,
  PluginService,
  PluginServiceMethod,
  ServiceCallContext,
  ServiceCallScope,
  ServiceCallerAuthority,
  ServiceHandle,
} from "@yomni/contracts/plugin";
import {
  RUN_EXECUTION_OWNER as OWNER,
  RUN_EXECUTION_QUERY,
  RUN_EXECUTION_COMMANDS,
  RUN_EXECUTION_CONTROL,
  RUN_EXECUTION_MANAGEMENT,
  RUN_EXECUTION_SCHEDULING,
  RUN_EXECUTION_DELEGATION,
  RUN_EXECUTION_OBSERVATIONS,
  RUN_OBSERVATION_GENERATION,
  RUN_QUERY_METHODS,
  RUN_COMMAND_METHODS,
  RUN_CONTROL_METHODS,
  RUN_MANAGEMENT_METHODS,
  RUN_SCHEDULING_METHODS,
  RUN_DELEGATION_METHODS,
  RUN_OBSERVATION_METHODS,
  type RunEvent,
  type RunExecutionContext,
} from "@yomni/contracts/run-execution";
import { conversationWorkflowClient } from "@yomni/plugin-sdk/conversation-workflow";
import { runStateClient } from "@yomni/plugin-sdk/run-state";
import { AttachmentClient } from "@yomni/plugin-sdk/attachments";
import { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
import { WorkspaceResourceClient } from "@yomni/plugin-sdk/workspace-resources";
import { WorktreesClient } from "@yomni/plugin-sdk/worktrees";
import { AgentSupportClient } from "@yomni/plugin-sdk/agent-support";
import {
  modelCliRuntime,
  MODEL_CLI_RUNTIME_CONTRACT,
} from "@yomni/plugin-sdk/model-cli";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import { SessionEventJournal } from "@yomni/plugin-sdk/session-event-journal";
import { RunService } from "./run-service";
import { ModelProfileService } from "./model-profile-service";
import { RunToolExecutors } from "./run-tool-executors";
import { FinalizationGateway } from "./finalization-gateway";
import { ObservationBudgets } from "./observation-budget";
import { RunHookDeniedError } from "./run-hook-denied-error";
import { TaskCoordinator } from "./task-coordinator";
import type {
  CompletedRunObservation,
  ModelSelection,
  ObservationGenerator,
  SessionId,
  StartRunInput,
  ToolContext,
} from "./domain";
import manifest from "../yomni-manifest.json";
import { ConversationWorkspaceClient } from "@yomni/plugin-sdk/workspace-bindings";

const argumentsInput = z.object({ args: z.array(z.unknown()) }).strict();
const operationContext = z
  .object({
    projectId: z.string().min(1).optional(),
    sessionId: z.string(),
    runId: z.string(),
    toolCallId: z.string().optional(),
    workspacePath: z.string().optional(),
    userMessage: z.object({ id: z.string(), text: z.string() }).optional(),
  })
  .strict();

export const activate: PluginModule["activate"] = async (host) => {
  workspaceServices(host);
  const diagnostics = host.services?.diagnostics
    ? new DiagnosticsClient(host.services.diagnostics)
    : undefined;
  const scopes = new AsyncLocalStorage<ServiceCallScope>();
  const policies = new AsyncLocalStorage<{
    permissionBudget?: readonly string[];
    readOnly?: boolean;
    nativeProcess?: boolean;
    scheduledOwner?: string;
  }>();
  const gateway = new FinalizationGateway(
    host.signal,
    host.lifetime.revokedSignal,
  );
  const budgets = new ObservationBudgets();
  const calls = new Set<Promise<unknown>>();
  const notifications = new Set<Promise<unknown>>();
  const listeners = new Set<
    (event: RunEvent, projectId?: string, scheduledOwner?: string) => void
  >();
  const pinned = new Map<string, ServiceHandle>();
  const authorities = new Map<
    string,
    { authority: ServiceCallerAuthority; projectId?: string }
  >();
  const updateLeases = new Map<
    string,
    { owner: string; resume: () => void; detach: () => void }
  >();
  let run!: RunService;
  const ownerRunner = AsyncResource.bind(<T>(operation: () => T) =>
    operation(),
  ) as <T>(operation: () => T) => T;
  function launchOwned<T>(operation: () => T): T {
    const scope = scopes.getStore() ?? {};
    const policy = policies.getStore() ?? {};
    return ownerRunner(() =>
      scopes.run(scope, () => policies.run(policy, operation)),
    );
  }

  function track<T>(
    set: Set<Promise<unknown>>,
    operation: Promise<T>,
  ): Promise<T> {
    set.add(operation);
    void operation.then(
      () => set.delete(operation),
      () => set.delete(operation),
    );
    return operation;
  }
  function service(
    alias: string,
    completion: readonly string[] | true = [],
  ): ServiceHandle {
    const selected = host.signal.aborted
      ? pinned.get(alias)
      : host.services?.[alias];
    if (!selected)
      throw new Error(
        `Enable and connect the ${alias} provider before continuing this operation`,
      );
    if (!host.signal.aborted) pinned.set(alias, selected);
    return {
      apiVersion: selected.apiVersion,
      call(method, input, extra) {
        const scope = { ...scopes.getStore(), ...extra };
        if (completion === true || completion.includes(method))
          return gateway.invoke(scope, (finalScope) =>
            host.signal.aborted
              ? selected.call(method, input, finalScope)
              : launchOwned(() => selected.call(method, input, finalScope)),
          );
        host.signal.throwIfAborted();
        return launchOwned(() =>
          selected.call(method, input, { signal: host.signal, ...scope }),
        );
      },
      stream(method, input, extra) {
        host.signal.throwIfAborted();
        return launchOwned(() =>
          selected.stream(method, input, {
            signal: host.signal,
            ...scopes.getStore(),
            ...extra,
          }),
        );
      },
      subscribe(event, extra) {
        return selected.subscribe(event, { ...scopes.getStore(), ...extra });
      },
    };
  }
  const workflow = conversationWorkflowClient({
    query: service("workflowQuery", true),
    write: service("workflowWrite", true),
    runs: service("workflowRuns", true),
    queue: service("workflowQueue", true),
  });
  const state = runStateClient({
    query: service("runQuery", true),
    write: service("runWrite", true),
    journalQuery: service("journalQuery", true),
    journalWrite: service("journalWrite", true),
  });
  const journal = new SessionEventJournal({
    list: (id) => gateway.retryOnQuiesce(() => state.journal.list(id)),
    append: (event) =>
      gateway.retryOnQuiesce(() => state.journal.append(event)),
    appendBatch: (events) =>
      gateway.retryOnQuiesce(() => state.journal.appendBatch(events)),
  });
  const models = new ModelProfileService({
    authorizeExecution(profile, harness) {
      if (
        (profile.connection?.kind === "agent" ||
          profile.harnesses?.some((route) => route.id === harness && route.protocol)) &&
        !policies.getStore()?.nativeProcess
      )
        throw new Error(
          "Grant native process execution before starting this CLI agent",
        );
    },
    get profiles() {
      return service("modelProfiles");
    },
    get selection() {
      return service("modelSelection");
    },
    async select(alias, binding, scope) {
      if (!host.selectService)
        throw new Error("Model provider selection is unavailable");
      return host.selectService(alias, binding, scope);
    },
    async cliRuntime(profileId, input, dependencies) {
      const selected = (await service("modelSelection").call(
        "resolve",
        input.selection,
      )) as import("@yomni/contracts/model-profiles").ResolvedModelSelection;
      const provider = selected.provider;
      if (
        dependencies &&
        provider.kind === "cli" &&
        provider.agentRuntime?.contract === AGENT_RUNTIME_CONTRACT.contract &&
        provider.agentRuntime.apiVersion === AGENT_RUNTIME_CONTRACT.apiVersion &&
        provider.agentRuntime.transport === AGENT_RUNTIME_CONTRACT.transport &&
        provider.agentRuntime.id.startsWith(`${provider.owner}.`)
      )
        return createAgent(dependencies, provider.agentRuntime.id);
      if (
        provider.service.contract !== MODEL_CLI_RUNTIME_CONTRACT.contract ||
        provider.service.apiVersion !== MODEL_CLI_RUNTIME_CONTRACT.apiVersion ||
        (provider.service.transport ?? "clone") !== "clone" ||
        !provider.service.id.startsWith(`${provider.owner}.`)
      )
        throw new Error("The selected provider does not offer a CLI runtime");
      if (!host.selectService)
        throw new Error("CLI runtime selection is unavailable");
      return modelCliRuntime(
        await host.selectService(
          "cliRuntime",
          { provider: provider.owner, service: provider.service.id },
          scopes.getStore(),
        ),
        profileId,
        input,
      );
    },
  });
  const tools = new RunToolExecutors(
    () =>
      new AgentToolsClient({
        catalog: service("toolsCatalog"),
        execution: service("toolsExecution", ["close"]),
      }),
    host.lifetime.revokedSignal,
    () => {
      const policy = policies.getStore();
      return policy
        ? {
            ...(policy.permissionBudget
              ? { permissionBudget: policy.permissionBudget }
              : {}),
            ...(policy.readOnly ? { readOnly: true } : {}),
          }
        : undefined;
    },
  );
  const attachments = () =>
    new AttachmentClient({ catalog: service("attachmentCatalog") });
  const uploadMany: AttachmentClient["uploadMany"] = (files) =>
    new AttachmentClient({ uploads: service("attachmentUploads") }).uploadMany(files);
  const resources = () =>
    new WorkspaceResourceClient(
      service("workspaceResources"),
      service("workspaceLeases"),
    );
  async function workspace(
    projectId: string | undefined,
    sessionId: string,
    requestedResource?: string,
  ): Promise<WorkspaceResource | undefined> {
    const conversation = await workflow.get(sessionId as SessionId);
    if (!conversation || conversation.projectId !== projectId)
      throw new Error("Conversation unavailable in this scope");
    const binding = conversation.workspaceBinding?.resourceId;
    if (binding && requestedResource && binding !== requestedResource)
      throw new Error(
        "Workspace binding changed; choose the current conversation workspace",
      );
    let resource = binding ?? requestedResource;
    if (!resource && host.services?.workspaceBindings) {
      const prepared = await new ConversationWorkspaceClient(
        service("workspaceBindings"),
      ).ensure({
        sessionId,
        ...(projectId ? { projectId } : {}),
      });
      resource = prepared.resourceId;
    }
    return resource
      ? resources().resolve(resource, {
          sessionId,
          ...(projectId ? { projectId } : {}),
        })
      : undefined;
  }
  function available(
    owner: string,
    projectId: string | undefined,
    permission: string,
  ): boolean {
    const entry = authorities.get(JSON.stringify([owner, projectId]));
    return (
      !!entry &&
      entry.authority.available() &&
      entry.authority.grantedPermissions.includes(permission) &&
      !entry.authority.signal.aborted
    );
  }
  function support(scope?: ServiceCallScope): AgentSupportClient {
    return new AgentSupportClient(
      {
        context: service("context"),
        prompts: service("prompts"),
        hooks: service("hooks"),
        lifecycle: service("lifecycle", ["runFinished"]),
        changes: service("changes", ["finish", "dispose"]),
        observations: service("observations"),
        workspace: service("workspacePreparation"),
      },
      scope,
    );
  }
  function optionalProject<T extends { projectId?: string | undefined }>(
    input: T,
  ): Omit<T, "projectId"> & { projectId?: string } {
    const { projectId, ...rest } = input;
    return { ...rest, ...(projectId ? { projectId } : {}) };
  }
  function contextScope(
    request: { sessionId: string; projectId?: string | undefined },
    signal?: AbortSignal,
  ): ServiceCallScope {
    return {
      sessionId: request.sessionId,
      ...(request.projectId ? { projectId: request.projectId } : {}),
      ...(signal ? { signal } : {}),
    };
  }
  async function deliverObservation(
    event: CompletedRunObservation,
    generate: ObservationGenerator,
    signal: AbortSignal,
    owner?: string,
  ): Promise<"done" | "retry"> {
    const owners = owner
      ? [owner]
      : await support({ signal }).observationOwners(event.projectId);
    const results = await Promise.allSettled(
      owners.map(async (observer) => {
        const ticket = budgets.open(observer, event, signal, generate);
        try {
          return await support(contextScope(event, signal)).deliverObservation(
            observer,
            optionalProject(event),
            {
              token: ticket.token,
              binding: {
                provider: host.pluginId,
                service: `${OWNER}.observation-generation`,
              },
            },
          );
        } finally {
          ticket.close();
        }
      }),
    );
    return results.some(
      (result) => result.status === "rejected" || result.value === "retry",
    )
      ? "retry"
      : "done";
  }
  const createAgent = (
    dependencies: AgentRuntimeDependencies,
    harness?: string,
  ) => ({
    async *run(request: import("@yomni/contracts").ModelRequest) {
      let handle: ServiceHandle;
      let providerMayExecuteTools = false;
      if (harness) {
        const provider = host.catalog
          ?.list()
          .find(
            (entry) =>
              entry.enabled &&
              (entry.available || entry.demandable) &&
              harness.startsWith(entry.manifest.id + ".") &&
              entry.manifest.provides?.[harness]?.contract ===
                "yomni.agent.runtime" &&
              entry.manifest.provides[harness]?.apiVersion === 1 &&
              entry.manifest.provides[harness]?.transport === "reference",
          );
        if (!provider || !host.selectService)
          throw new Error(
            "The selected harness is unavailable. Enable it or choose another harness.",
          );
        providerMayExecuteTools = provider.grantedPermissions.includes("yomni.process.spawn");
        handle = await host.selectService(
          "agentRuntime",
          { provider: provider.manifest.id, service: harness },
          {
            ...scopes.getStore(),
            signal: request.signal,
            sessionId: request.sessionId,
            ...(request.projectId ? { projectId: request.projectId } : {}),
          },
        );
      } else handle = service("agentRuntime");
      const composed = {
        ...dependencies,
        nativeProcessAllowed: policies.getStore()?.nativeProcess === true,
        transformPromptDocument: async (
          blocks: readonly import("@yomni/contracts").PromptDocumentBlock[],
          input: import("@yomni/contracts").PromptSectionRequest,
        ) =>
          support(contextScope(input, input.signal)).transformPromptDocument(
            blocks,
            {
              sessionId: input.sessionId,
              runId: input.runId,
              ...(input.projectId ? { projectId: input.projectId } : {}),
              ...(input.workspacePath
                ? { workspacePath: input.workspacePath }
                : {}),
              ...(input.availableToolIds
                ? { availableToolIds: input.availableToolIds }
                : {}),
            },
          ),
      } satisfies AgentRuntimeDependencies;
      const stream = handle.stream(
        "run",
        { dependencies: composed, request } satisfies AgentRunInvocation,
        {
          signal: request.signal,
          sessionId: request.sessionId,
          ...(request.projectId ? { projectId: request.projectId } : {}),
        },
      );
      try {
        for await (const value of stream) {
          const event = value as AgentEvent;
          if (event.type === "external-tool" &&
              (!providerMayExecuteTools || !composed.nativeProcessAllowed || !dependencies.externalToolsAllowed))
            throw new Error("The selected harness cannot report native tools in this run");
          yield event;
        }
      } finally {
        await stream.return?.();
      }
    },
  });
  const recordRun = runDiagnostics((event, sessionId) => void diagnostics?.record(event, sessionId));
  run = new RunService(
    workflow,
    models,
    journal,
    (event) => {
      recordRun(event);
      const projectId = run.identity(event.runId, event.sessionId)?.projectId;
      const scheduledOwner = policies.getStore()?.scheduledOwner;
      const pending = gateway.invoke(undefined, async () => {
        for (const emit of listeners) emit(event, projectId, scheduledOwner);
      });
      void track(notifications, pending).catch((error) => {
        if (!host.lifetime.revokedSignal.aborted)
          console.warn("Run notification could not be delivered", error);
      });
    },
    (profile, input) => models.createAdapter(profile, input),
    tools,
    async (projectId, sessionId, resourceId) =>
      (await workspace(projectId, sessionId, resourceId))?.path,
    {
      resolve: (ids) => attachments().resolve(ids),
      image: (id) => attachments().image(id),
      uploadMany,
    },
    async ({ signal, toolVersions: _versions, ...request }) =>
      support(contextScope(request, signal)).collectContext(request),
    async ({ signal, ...request }) =>
      support(contextScope(request, signal)).collectPromptSections(request),
    (event, generate, signal = host.signal) =>
      deliverObservation(event, generate, signal),
    createAgent,
    async ({
      signal,
      lifetimeSignal: _lifetime,
      command: _command,
      ...request
    }) => {
      const scope = contextScope(request);
      const capture = await support({ ...scope, signal }).beginChanges(
        optionalProject(request),
      );
      return {
        finish: () => support(scope).finishChanges(capture.id),
        dispose: () => support(scope).disposeChanges(capture.id),
      };
    },
    (owner, projectId) => available(owner, projectId, "yomni.runs.delegate"),
    (owner, projectId) => available(owner, projectId, "yomni.runs.schedule"),
    {
      beforePrompt: async ({ signal, ...request }) => {
        const decision = await support(
          contextScope(request, signal),
        ).beforePrompt(optionalProject(request));
        if (!decision.allowed) throw new RunHookDeniedError(decision.reason);
      },
      runFinished: async ({ signal, ...request }) => {
        await support(contextScope(request, signal)).runFinished(
          optionalProject(request),
        );
      },
    },
    launchOwned,
    async (target, runId) => {
      if (!host.services?.toolsCatalog) return false;
      const client = new AgentToolsClient({ catalog: service("toolsCatalog") }).withScope({
        ...(target.projectId ? { projectId: target.projectId } : {}),
        sessionId: target.sessionId, signal: host.signal,
      });
      return (await client.approvals(runId)).pending.some(item => item.sessionId === target.sessionId && item.runId === runId);
    },
    (cause) => void diagnostics?.failure("run.queue.journal", cause, 1, scopes.getStore()?.sessionId),
    new ConversationNaming({
      signal: host.signal,
      profiles: () => models.list(),
      complete: (request, signal) => new BackgroundModelsClient({
        inference: service("backgroundInference"),
      }).complete(request, signal),
      apply: (...args) => workflow.applyRunTitle(...args),
      track: (task) => track(calls, task),
    }),
    (event, sessionId) => void diagnostics?.record(event, sessionId ?? scopes.getStore()?.sessionId),
  );
  run.delegation.backgroundTasks = async (child) => {
    if (!host.services?.taskCatalog || !child.run) return undefined;
    return await service("taskCatalog").call("listForRun", { runId: child.run.runId }, {
      signal: host.signal,
      sessionId: child.id,
      ...(child.projectId ? { projectId: child.projectId } : {}),
    }) as readonly import("@yomni/contracts").DelegationBackgroundTask[];
  };
  run.setWorkspaceLease(async (input, signal) => {
    const resource = await workspace(
      input.projectId,
      input.sessionId,
      input.workspaceResource,
    );
    if (!resource)
      throw new Error("Choose a workspace resource before starting this run");
    return resources().acquire(resource.id, {
      signal,
      sessionId: input.sessionId,
      ...(input.projectId ? { projectId: input.projectId } : {}),
    });
  });
  const tasks = new TaskCoordinator(workflow, models, run, resources, () =>
    host.services?.worktrees
      ? new WorktreesClient(service("worktrees"))
      : undefined,
  );
  run.resolveExecutor = async (reference, context) =>
    (await service("executors").call(
      "resolve",
      {
        reference,
        ...(context.projectId ? { projectId: context.projectId } : {}),
        sessionId: context.sessionId,
      },
      {
        signal: context.signal,
        sessionId: context.sessionId,
        ...(context.projectId ? { projectId: context.projectId } : {}),
      },
    )) as import("@yomni/contracts").ConversationExecutorResolutionResult;
  run.executorAvailable = (reference) =>
    !!host.services?.executors &&
    (host.catalog?.list() ?? []).some(
      (row) =>
        row.available &&
        row.enabled &&
        row.manifest.provides?.[reference.source]?.contract ===
          "yomni.executors.source",
    );
  const executorSourceChanges = host.catalog?.changes(host.signal);
  const watchingExecutorSources = (async () => {
    try {
      if (executorSourceChanges)
        for await (const _revision of executorSourceChanges)
          run.delegation.stopUnavailable();
    } catch (error) {
      if (!host.signal.aborted)
        console.warn("Agent source availability could not be refreshed", error);
    }
  })();
  host.lifetime.defer(async () => {
    await executorSourceChanges?.return?.();
    await watchingExecutorSources;
  });
  run.setWorkspacePreparation({
    plan: async ({
      signal,
      reportProgress: _progress,
      toolVersions: _versions,
      ...request
    }) => support(contextScope(request, signal)).workspacePlan(request),
    prepare: async (
      id,
      {
        signal,
        reportProgress: _progress,
        toolVersions: _versions,
        ...request
      },
      report,
    ) => {
      const stream = support(contextScope(request, signal)).prepareWorkspace(
        id,
        request,
      );
      let result: { resourceId: string; path: string } | undefined;
      try {
        for await (const raw of stream) {
          const event = raw as
            | { type: "progress"; label: string; detail?: string }
            | { type: "result"; resourceId: string; path: string };
          if (event.type === "progress")
            await report({
              label: event.label,
              ...(event.detail ? { detail: event.detail } : {}),
            });
          else if (event.type === "result")
            result = { resourceId: event.resourceId, path: event.path };
        }
      } finally {
        await stream.return?.();
      }
      if (!result)
        throw new Error(
          "Workspace preparation ended without a resource; retry the workspace provider",
        );
      return result;
    },
    bind: async (projectId, sessionId, resource) => {
      const actual = await resources().resolve(resource.resourceId, {
        sessionId,
        ...(projectId ? { projectId } : {}),
      });
      if (actual.path !== resource.path)
        throw new Error(
          "Prepared workspace changed; retry workspace preparation",
        );
      await workflow.setWorkspaceBinding(sessionId as SessionId, projectId, {
        resourceId: actual.id,
        path: actual.path,
      });
    },
  });
  run.observationSchedule = (items) => {
    if (host.services?.observations && !host.signal.aborted)
      void track(
        notifications,
        support().scheduleObservations(items.map(optionalProject)),
      ).catch((error) =>
        console.warn("Observation scheduling update unavailable", error),
      );
  };
  const offCreated = workflow
    .withScope({ signal: host.lifetime.revokedSignal })
    .onCreated((conversation) => {
      if (host.signal.aborted) return;
      const pending = launchOwned(async () => {
        const resource = await workspace(
          conversation.projectId,
          conversation.id,
        );
        await support(
          contextScope(
            { sessionId: conversation.id, projectId: conversation.projectId },
            host.signal,
          ),
        ).sessionCreated({
          ...(conversation.projectId
            ? { projectId: conversation.projectId }
            : {}),
          sessionId: conversation.id,
          runId: `session-created:${conversation.id}`,
          ...(resource ? { workspacePath: resource.path } : {}),
        });
      });
      void track(notifications, pending).catch((error) => {
        if (!host.signal.aborted)
          console.warn("Session creation hook unavailable", error);
      });
    });
  const offDeleted = workflow
    .withScope({ signal: host.lifetime.revokedSignal })
    .onChanged((change) => {
      if (change.deleted) run.cancelSession(change.sessionId);
    });
  const externalInputs = new ConversationRunBridge({
    conversations: workflow,
    runs: () => run,
    attachments: {
      uploadMany,
      remove: (ids) =>
        new AttachmentClient({ content: service("attachmentContent") }).remove(
          ids,
        ),
      get: (id) => attachments().get(id),
      bytes: (id) => attachments().bytes(id),
    },
    approvals: () => ({
      list: async () =>
        host.services?.toolsCatalog
          ? (
              await new AgentToolsClient({
                catalog: service("toolsCatalog"),
              }).approvals()
            ).pending
          : [],
      resolve: (id, allow) =>
        new AgentToolsClient({
          management: service("toolsManagement"),
        }).resolveApproval(id, allow),
    }),
    models: async () =>
      (await models.list())
        .filter((profile) => profile.enabled && profile.purpose !== "embedding")
        .map((profile) => ({
          profileId: profile.id,
          name: profile.name,
          models: profile.models.length
            ? profile.models
            : [profile.defaultModel],
        })),
    executors: async (projectId, signal) =>
      host.services?.executors
        ? service("executors").call(
            "list",
            { ...(projectId ? { projectId } : {}) },
            { signal, ...(projectId ? { projectId } : {}) },
          )
        : undefined,
    receiptPath: join(host.storagePath, "external-run-receipts.json"),
  });
  await externalInputs.initialize();
  const submissions = new RunSubmissions(host.storagePath, (cause, sessionId) => {
    void diagnostics?.failure("run.submission.storage", cause, 1, sessionId);
  });
  const continuations = new RunContinuations(submissions.offers, async ({ sessionId }) => {
    const chat = await workflow.get(sessionId as SessionId);
    return chat && !chat.deletedAt ? chat : undefined;
  }, (cause, sessionId) => void diagnostics?.failure("run.continuation.storage", cause, 1, sessionId));
  if (existsSync(join(host.storagePath, "run-submissions.sqlite"))) {
    try { submissions.offers.recover(); }
    catch (error) { void diagnostics?.failure("run.continuation.recover", error, 1); }
  }
  const quiesce = () => run.quiesce();
  host.signal.addEventListener("abort", quiesce, { once: true });
  host.lifetime.defer(() => {
    host.signal.removeEventListener("abort", quiesce);
    offCreated();
    offDeleted();
    for (const token of [...updateLeases.keys()]) releaseUpdate(token);
    listeners.clear();
    budgets.close();
    gateway.close();
  });
  host.lifetime.finalize(async (lease) => {
    gateway.enter(lease);
    run.quiesce();
    budgets.close();
    try {
      const results = await Promise.allSettled([
        externalInputs.close(),
        run.close(),
        (async () => {
          while (calls.size) await Promise.allSettled([...calls]);
        })(),
      ]);
      submissions.close();
      const toolsResult = await Promise.allSettled([tools.close()]);
      while (notifications.size) await Promise.allSettled([...notifications]);
      const failures = [...results, ...toolsResult]
        .filter(
          (result): result is PromiseRejectedResult =>
            result.status === "rejected",
        )
        .map((result) => result.reason);
      if (failures.length)
        throw new AggregateError(failures, "Runs did not fully drain");
    } finally {
      gateway.close();
    }
  });
  await run.initializeObservationReplay(
    join(host.storagePath, "observations.json"),
  );
  run.preserveToolWaits(
    (id) => gateway.retryOnQuiesce(() => state.get(id)),
    () => {
      const policy = policies.getStore();
      return Boolean(
        policy && !policy.permissionBudget && !policy.readOnly && !policy.scheduledOwner,
      );
    },
  );
  const toolWaits = (await state.list()).filter((item) => item.data.toolWait);
  for (const waiting of toolWaits) {
    const wait = waiting.data.toolWait!;
    const scope = {
      sessionId: waiting.sessionId,
      ...(wait.projectId ? { projectId: wait.projectId } : {}),
    };
    void track(calls, scopes.run(scope, () => {
      return run.reopenToolWait(
        waiting,
        () => state.get(waiting.sessionId, scope),
        (wait) => {
          const sources = host.catalog?.list() ?? [];
          return [wait.source, wait.toolOwner].every((id) => sources.some(
            (source) => source.manifest.id === id && source.enabled &&
              (source.available || source.demandable),
          ));
        },
      );
    })).catch((error) => console.warn("Pending tool wait could not be restored", error));
  }

  function boundContext(
    value: unknown,
    context: ServiceCallContext,
  ): ToolContext {
    const data = operationContext.parse(value);
    if (
      (context.projectId && data.projectId !== context.projectId) ||
      (context.sessionId && data.sessionId !== context.sessionId)
    )
      throw new Error("Run operation scope mismatch");
    return { ...data, signal: context.signal } as ToolContext;
  }
  function remember(context: ServiceCallContext): void {
    const authority = context.callerAuthority;
    if (
      !authority ||
      authority.pluginId !== context.caller ||
      !authority.available()
    )
      throw new Error(
        "This operation requires a current enabled plugin caller",
      );
    authorities.set(JSON.stringify([context.caller, context.projectId]), {
      authority,
      ...(context.projectId ? { projectId: context.projectId } : {}),
    });
  }
  function releaseUpdate(token: string): void {
    const entry = updateLeases.get(token);
    if (!entry) return;
    updateLeases.delete(token);
    entry.detach();
    if (!updateLeases.size) entry.resume();
  }
  function assertScope(
    projectId: string | undefined,
    sessionId: string,
    context: ServiceCallContext,
  ): void {
    if (
      (context.projectId && context.projectId !== projectId) ||
      (context.sessionId && context.sessionId !== sessionId)
    )
      throw new Error(
        "Use the conversation and project bound to this operation",
      );
  }
  async function assertConversation(
    id: unknown,
    context: ServiceCallContext,
  ): Promise<void> {
    const sessionId = z.string().uuid().parse(id);
    const conversation = await workflow.get(sessionId as SessionId);
    if (!conversation)
      throw new Error("Conversation unavailable; reopen it before continuing");
    assertScope(conversation.projectId, sessionId, context);
  }
  async function authorizeStart(
    name: string,
    args: unknown[],
    context: ServiceCallContext,
  ): Promise<void> {
    const input = z
      .object({
        projectId: z.string().min(1).optional(),
        sessionId: z.string().uuid(),
        selection: z.object({ profileId: z.string().min(1) }).passthrough(),
        authorizationProjectId: z.string().optional(),
        submissionId: z.string().uuid().optional(),
      })
      .passthrough()
      .parse(args[0]);
    const scheduled =
      name.startsWith("startScheduled") || name === "continueScheduledRole";
    if (scheduled) {
      if (
        context.projectId &&
        context.projectId !== (input.authorizationProjectId ?? input.projectId)
      )
        throw new Error(
          "Use the task authorization scope bound to this operation",
        );
    } else assertScope(input.projectId, input.sessionId, context);
  }
  async function dispatch(
    name: string,
    args: unknown[],
    context: ServiceCallContext,
  ): Promise<unknown> {
    if (name === "schedulingOptions") {
      const projectId = z.string().min(1).optional().parse(args[0]);
      if (context.projectId && projectId !== context.projectId)
        throw new Error("Choose the project bound to this operation");
      return tasks.options(projectId, args[1] as string | undefined);
    }
    if (name === "scheduledTarget") {
      const projectId = z.string().min(1).optional().parse(args[0]);
      if (context.projectId && context.projectId !== (args[3] ?? projectId))
        throw new Error(
          "Choose the task authorization scope bound to this operation",
        );
      return tasks.target(
        projectId,
        args[1] as string,
        args[2] as ModelSelection,
        args[3] as string | undefined,
        args[4] as string | undefined,
      );
    }
    if (
      [
        "prepareScheduled",
        "archiveScheduledWorkspace",
        "scheduledWorkspaceStatus",
        "createScheduledWorkspaceBranch",
      ].includes(name)
    ) {
      const target = z
        .object({
          projectId: z.string().optional(),
          authorizationProjectId: z.string().optional(),
          sessionId: z.string(),
        })
        .passthrough()
        .parse(args[0]);
      if (
        (context.projectId &&
          context.projectId !==
            (target.authorizationProjectId ?? target.projectId)) ||
        (context.sessionId && context.sessionId !== target.sessionId)
      )
        throw new Error("Choose the task bound to this operation");
      if (name === "prepareScheduled")
        return tasks.prepare(
          context.caller,
          args[0] as never,
          args[1] as string,
          args[2] as boolean,
          args[3] as never,
        );
      return tasks.manage(
        context.caller,
        args[0] as never,
        name === "archiveScheduledWorkspace"
          ? "archive"
          : name === "scheduledWorkspaceStatus"
            ? "inspect"
            : "branch",
        args[1] as string | undefined,
      );
    }
    if (
      [
        "start",
        "retryQueued",
        "interruptWithQueued",
        "startScheduledRun",
        "startScheduledRole",
        "continueScheduledRole",
      ].includes(name)
    )
      await authorizeStart(name, args, context);
    if (name === "offer" || name === "dismiss") {
      const target = z.object({
        sessionId: z.string().uuid(), projectId: z.string().min(1).optional(), runId: z.string().min(1),
      });
      if (name === "offer") {
        const value = target.strict().parse(args[0]);
        assertScope(value.projectId, value.sessionId, context);
        return continuations.offer(value);
      }
      const value = target.extend({ witness: z.string().min(1) }).strict().parse(args[0]);
      assertScope(value.projectId, value.sessionId, context);
      const result = await continuations.dismiss(value);
      if (result.dismissed) void diagnostics?.record({
        operation: result.unconfirmed ? "run.continuation.dismiss.unconfirmed" : "run.continuation.dismiss",
        level: result.unconfirmed ? "warn" : "info",
      }, value.sessionId);
      return result;
    }
    if (name === "start") return submissions.start(context.caller, args[0] as StartRunInput, {
      list: () => run.list(),
      start: input => continuations.start(input, () => run.start(input), context.signal),
    });
    if (["enqueue", "steerQueued"].includes(name)) {
      const input = z
        .object({
          projectId: z.string().optional(),
          sessionId: z.string().uuid(),
        })
        .passthrough()
        .parse(args[0]);
      assertScope(input.projectId, input.sessionId, context);
    }
    if (
      [
        "deleteMessageTurn",
        "deleteSession",
        "cancelSession",
        "isSessionBusy",
      ].includes(name) &&
      (context.projectId || context.sessionId)
    )
      await assertConversation(args[0], context);
    if (name === "bindScheduledSource") {
      const source = z
        .object({
          owner: z.literal(context.caller),
          projectId: z.string().optional(),
        })
        .passthrough()
        .parse(args[1]);
      if (
        !context.callerAuthority!.grantedPermissions.includes(
          "yomni.conversation-workflow.write",
        )
      )
        throw new Error(
          "Grant conversation workflow management before binding a task source",
        );
      if (context.projectId && source.projectId !== context.projectId)
        throw new Error("Task source belongs to another authorization scope");
    }
    if (["cancel", "continueWithoutWorkspacePreparation"].includes(name)) {
      const identity = run.identity(
        args[0] as import("./domain").RunId,
        context.sessionId,
      );
      if (identity)
        assertScope(identity.projectId, identity.sessionId, context);
      else if (context.projectId || context.sessionId) return false;
    }
    if (
      ["cancelAll", "suspendForUpdate", "resumeAfterUpdate"].includes(name) &&
      (context.projectId || context.sessionId)
    )
      throw new Error(
        "Use application run management outside a conversation-scoped operation",
      );
    if (name === "list")
      return (await run.list()).filter(
        (item) =>
          (!context.projectId || item.projectId === context.projectId) &&
          (!context.sessionId || item.sessionId === context.sessionId),
      );
    if (name === "hasUnsettledWork" && (context.projectId || context.sessionId))
      return (await run.list()).some(
        (item) =>
          (!context.projectId || item.projectId === context.projectId) &&
          (!context.sessionId || item.sessionId === context.sessionId) &&
          ["starting", "running", "pause-requested", "paused"].includes(
            item.status,
          ),
      );
    if (name === "isSessionBusy") return run.isSessionBusy(args[0] as string);
    if (name === "suspendForUpdate") {
      const token = randomUUID();
      const signal = context.ownerSignal ?? context.callerAuthority!.signal;
      const release = () => releaseUpdate(token);
      updateLeases.set(token, {
        owner: context.caller,
        resume: run.suspendForUpdate(),
        detach: () => signal.removeEventListener("abort", release),
      });
      signal.addEventListener("abort", release, { once: true });
      if (signal.aborted) release();
      return token;
    }
    if (name === "resumeAfterUpdate") {
      const entry = updateLeases.get(args[0] as string);
      if (!entry || entry.owner !== context.caller)
        throw new Error("Update suspension is unavailable for this caller");
      releaseUpdate(args[0] as string);
      return;
    }
    if (name === "captureScheduledTarget") {
      const target = run.captureScheduledTarget(boundContext(args[0], context));
      const binding = (await workflow.get(target.sessionId as SessionId))
        ?.workspaceBinding?.resourceId;
      return { ...target, ...(binding ? { workspaceResource: binding } : {}) };
    }
    if (name === "requestObservation")
      return run.requestObservation(
        context.caller,
        boundContext(args[0], context),
        args[1] as ModelSelection,
        (event, generate, signal) =>
          deliverObservation(event, generate, signal, context.caller),
      );
    if (name === "startScheduledRun")
      return run.startScheduledRun(
        context.caller,
        args[0] as never,
        args[1] as string,
        context.ownerSignal ?? host.signal,
        args[2] as never,
      );
    if (name === "startScheduledRole")
      return run.startScheduledRole(
        context.caller,
        args[0] as never,
        args[1] as never,
        args[2] as string,
        context.ownerSignal ?? host.signal,
        args[3] as never,
      );
    if (name === "continueScheduledRole")
      return run.continueScheduledRole(
        context.caller,
        args[0] as never,
        args[1] as string,
        args[2] as string,
        context.ownerSignal ?? host.signal,
      );
    if (
      [
        "stopScheduledRun",
        "scheduledRunResult",
        "scheduledRunSnapshot",
        "scheduledTaskWorkspace",
      ].includes(name)
    )
      return (
        run[name as "stopScheduledRun"] as (...values: unknown[]) => unknown
      ).call(run, context.caller, ...args);
    if (name === "inspectScheduledTarget")
      return run.inspectScheduledTarget(
        args[0] as never,
        args[1] as string | undefined,
        context.caller,
      );
    const method = (
      run as unknown as Record<string, (...values: unknown[]) => unknown>
    )[name];
    if (!method) throw new Error("Run operation is unavailable");
    return method.apply(run, args);
  }
  function methods(
    names: readonly string[],
    permission: string,
    delegation = false,
  ): Record<string, PluginServiceMethod> {
    return Object.fromEntries(
      names.map((name) => [
        name,
        {
          requiredPermissions: [permission],
          timeoutMs: 120_000,
          async call(input: unknown, context: ServiceCallContext) {
            context.signal.throwIfAborted();
            host.signal.throwIfAborted();
            assertServiceCallPermissions(context, [permission], {
              readOnly: [
                "list",
                "isSessionBusy",
                "hasUnsettledWork",
                "offer",
                "inspectScheduledTarget",
                "scheduledRunResult",
                "scheduledRunSnapshot",
                "scheduledTaskWorkspace",
                "schedulingOptions",
                "scheduledTarget",
                "scheduledWorkspaceStatus",
                "options",
                "roles",
                "wait",
              ].includes(name),
            });
            const args = argumentsInput.parse(input).args;
            const restrictions = [
              "start",
              "retryQueued",
              "interruptWithQueued",
            ].includes(name)
              ? z
                  .object({
                    permissionBudget: z.array(z.string()).optional(),
                    readOnly: z.boolean().optional(),
                  })
                  .strict()
                  .optional()
                  .parse(
                    (args[0] as { toolRestrictions?: unknown } | undefined)
                      ?.toolRestrictions,
                  )
              : undefined;
            const pending = invokeOwned(
              context,
              async () => {
                if (delegation) {
                  const api = run.delegation.api(
                    context.caller,
                    context.ownerSignal ?? host.signal,
                  );
                  const values =
                    name === "options"
                      ? args
                      : [boundContext(args[0], context), ...args.slice(1)];
                  return (
                    api[name as keyof typeof api] as (
                      ...parameters: unknown[]
                    ) => unknown
                  ).apply(api, values);
                }
                return dispatch(name, args, context);
              },
              restrictions,
              [
                "startScheduledRun",
                "startScheduledRole",
                "continueScheduledRole",
              ].includes(name),
            );
            return track(calls, pending);
          },
        } satisfies PluginServiceMethod,
      ]),
    );
  }
  function invokeOwned<T>(
    context: ServiceCallContext,
    operation: () => T,
    restrictions?: {
      permissionBudget?: readonly string[] | undefined;
      readOnly?: boolean | undefined;
    },
    scheduled = false,
  ): T {
    remember(context);
    const scope = {
      ...(context.projectId ? { projectId: context.projectId } : {}),
      ...(context.sessionId ? { sessionId: context.sessionId } : {}),
    };
    const authority = context.callerAuthority!;
    const permissionBudget = restrictions?.permissionBudget
      ? authority.permissionBudget
        ? restrictions.permissionBudget.filter((permission) =>
            authority.permissionBudget!.includes(permission),
          )
        : restrictions.permissionBudget
      : authority.permissionBudget;
    const policy = {
      ...(scheduled ? { scheduledOwner: context.caller } : {}),
      nativeProcess:
        authority.grantedPermissions.includes("yomni.process.spawn") &&
        !(authority.readOnly || restrictions?.readOnly) &&
        (!permissionBudget || permissionBudget.includes("yomni.process.spawn")),
      ...(permissionBudget ? { permissionBudget } : {}),
      ...(authority.readOnly || restrictions?.readOnly
        ? { readOnly: true }
        : {}),
    };
    return ownerRunner(() =>
      scopes.run(scope, () => policies.run(policy, operation)),
    );
  }
  const externalServices = conversationInputServices(
    externalInputs,
    (permission, call) => ({
      requiredPermissions: [permission],
      timeoutMs: 120_000,
      call(input, context) {
        assertServiceCallPermissions(context, [permission], {
          readOnly: permission === RUN_OBSERVE,
        });
        host.signal.throwIfAborted();
        return track(
          calls,
          Promise.resolve(invokeOwned(context, () => call(input, context))),
        );
      },
    }),
    () => (host.services?.questions ? service("questions") : undefined),
  );
  const group = (
    contract: { contract: string; apiVersion: number },
    names: readonly string[],
    permission: string,
    delegation = false,
  ): PluginService => ({
    ...contract,
    methods: methods(names, permission, delegation),
  });
  return {
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      ...externalServices,
      [`${OWNER}.query`]: {
        ...group(RUN_EXECUTION_QUERY, RUN_QUERY_METHODS, "yomni.runs.read"),
        events: {
          event: {
            completion: true,
            requiredPermissions: ["yomni.runs.read"],
            subscribe(emit, context) {
              const forward = (event: RunEvent, projectId?: string) => {
                if (
                  (!context.sessionId ||
                    context.sessionId === event.sessionId) &&
                  (!context.projectId || context.projectId === projectId)
                )
                  emit(event);
              };
              listeners.add(forward);
              return () => listeners.delete(forward);
            },
          },
        },
      },
      [`${OWNER}.continuations`]: group(
        { contract: "yomni.runs.continuations", apiVersion: 1 },
        ["offer", "dismiss"],
        "yomni.runs.execute",
      ),
      [`${OWNER}.commands`]: group(
        RUN_EXECUTION_COMMANDS,
        RUN_COMMAND_METHODS,
        "yomni.runs.execute",
      ),
      [`${OWNER}.control`]: group(
        RUN_EXECUTION_CONTROL,
        RUN_CONTROL_METHODS,
        "yomni.runs.interact",
      ),
      [`${OWNER}.management`]: group(
        RUN_EXECUTION_MANAGEMENT,
        RUN_MANAGEMENT_METHODS,
        "yomni.runs.manage",
      ),
      [`${OWNER}.scheduling`]: {
        ...group(
          RUN_EXECUTION_SCHEDULING,
          RUN_SCHEDULING_METHODS,
          "yomni.runs.schedule",
        ),
        events: {
          terminal: {
            completion: true,
            requiredPermissions: ["yomni.runs.schedule"],
            subscribe(emit, context) {
              assertServiceCallPermissions(context, ["yomni.runs.schedule"], {
                readOnly: true,
              });
              if (!context.sessionId)
                throw new Error(
                  "Choose a scheduled conversation before following its completion",
                );
              const forward = (
                event: RunEvent,
                projectId?: string,
                owner?: string,
              ) => {
                if (
                  owner !== context.caller ||
                  event.sessionId !== context.sessionId ||
                  (context.projectId && context.projectId !== projectId)
                )
                  return;
                const status =
                  event.type === "run.completed"
                    ? "completed"
                    : event.type === "run.cancelled"
                      ? "cancelled"
                      : event.type === "run.failed"
                        ? "failed"
                        : undefined;
                if (status) {
                  const modelIssue = event.type === "run.failed"
                    ? reportedModelConnectionError(event.message)
                    : undefined;
                  emit({ runId: event.runId, status, ...(modelIssue ? { modelIssue } : {}) });
                }
              };
              listeners.add(forward);
              return () => listeners.delete(forward);
            },
          },
        },
      },
      [`${OWNER}.delegation`]: group(
        RUN_EXECUTION_DELEGATION,
        RUN_DELEGATION_METHODS,
        "yomni.runs.delegate",
        true,
      ),
      [`${OWNER}.observations`]: group(
        RUN_EXECUTION_OBSERVATIONS,
        RUN_OBSERVATION_METHODS,
        "yomni.runs.observe",
      ),
      [`${OWNER}.observation-generation`]: {
        ...RUN_OBSERVATION_GENERATION,
        methods: {
          generate: {
            requiredPermissions: ["yomni.models.generate"],
            call: (input, context) =>
              budgets.generate(
                z
                  .object({
                    token: z.string().uuid(),
                    instructions: z.string(),
                  })
                  .strict()
                  .parse(input),
                context,
              ),
          },
        },
      },
    },
  };
};
