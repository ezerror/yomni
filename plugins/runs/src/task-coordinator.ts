import { z } from "zod";
import type {
  ModelSelection,
  SessionId,
  ScheduledTaskSource,
  ScheduledTaskWorkspace,
} from "./domain";
import type { RunExecutionTarget } from "@yomni/contracts/run-execution";
import type { ConversationWorkflowClient } from "@yomni/plugin-sdk/conversation-workflow";
import type { WorkspaceResourceClient } from "@yomni/plugin-sdk/workspace-resources";
import type {
  WorktreesClient,
  WorktreeResource,
} from "@yomni/plugin-sdk/worktrees";
import type { ModelProfileService } from "./model-profile-service";
import type { RunService } from "./run-service";
import { validateSelectionReasoning } from "./run-input-service";
import { publicModelOption } from "./public-model-option";
const label = z
  .string()
  .min(1)
  .refine((value) => !!value.trim());
const presentationSchema = z
  .object({
    label,
    locales: z
      .record(z.object({ title: label.optional() }).strict())
      .optional(),
    icon: z.enum(["clock", "workflow"]).optional(),
    panel: z
      .object({ id: z.string().min(1), resource: z.string().min(1).optional() })
      .strict()
      .optional(),
  })
  .strict();

const selectionSchema = z
  .object({
    profileId: z.string().min(1),
    model: z.string().min(1),
    reasoningEffort: z.enum([
      "none",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
      "default",
    ]),
    harness: z.string().min(1).max(200).optional(),
    fastMode: z.boolean().optional(),
    cliReasoning: z.string().optional(),
  })
  .strict();
const targetSchema = z
  .object({
    projectId: z.string().min(1).optional(),
    sessionId: z.string(),
    selection: selectionSchema,
    authorizationProjectId: z.string().min(1).optional(),
    workspaceResource: z.string().uuid().optional(),
  })
  .strict();
const sourceSchema = z
  .object({
    owner: z.string().optional(),
    taskId: z.string().min(1),
    workbenchId: z.string().min(1),
    reuseSession: z.boolean().optional(),
    workspace: z.literal("git-worktree").optional(),
    baseCommit: z
      .string()
      .regex(/^[0-9a-f]{40,64}$/i)
      .optional(),
    baseBranch: z.string().min(1).optional(),
    checkout: z.enum(["branch", "detached"]).optional(),
    includeLocalChanges: z.boolean().optional(),
    conversationMode: z.literal("native").optional(),
    presentation: z.unknown().optional(),
  })
  .strict();
type Source = NonNullable<
  Awaited<ReturnType<ConversationWorkflowClient["get"]>>
>["scheduledSource"];

/** Task metadata and run admission belong here; Git and directory ownership remain in their providers. */
export class TaskCoordinator {
  private readonly pending = new Map<string, Promise<unknown>>();
  constructor(
    private readonly workflow: ConversationWorkflowClient,
    private readonly models: ModelProfileService,
    private readonly run: RunService,
    private readonly resources: () => WorkspaceResourceClient,
    private readonly worktrees: () => WorktreesClient | undefined,
  ) {}

  private async locked<T>(
    key: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const previous = this.pending.get(key) ?? Promise.resolve();
    const task = previous.catch(() => {}).then(operation);
    this.pending.set(key, task);
    try {
      return await task;
    } finally {
      if (this.pending.get(key) === task) this.pending.delete(key);
    }
  }
  private backend(): WorktreesClient {
    const provider = this.worktrees();
    if (!provider)
      throw new Error(
        "Enable the worktrees provider before preparing an isolated task workspace",
      );
    return provider;
  }
  async options(projectId?: string, workspaceResource?: string) {
    const isolatedWorkspaces =
      !!workspaceResource &&
      !!this.worktrees() &&
      (await this.backend().available(
        z.string().uuid().parse(workspaceResource),
      ));
    return {
      isolatedWorkspaces,
      conversations: (await this.workflow.list(projectId))
        .filter((item) => !item.archived)
        .map(({ id, title }) => ({ id, title })),
      models: (await this.models.list())
        .filter((item) => item.enabled && item.purpose !== "embedding")
        .map((item) =>
          publicModelOption(
            item,
            [...new Set([item.defaultModel, ...item.models])].filter(Boolean),
          ),
        ),
    };
  }
  async target(
    projectId: string | undefined,
    sessionId: string,
    selection: ModelSelection,
    authorizationProjectId?: string,
    workspaceResource?: string,
  ): Promise<RunExecutionTarget> {
    const parsed = targetSchema.parse({
      ...(projectId ? { projectId } : {}),
      sessionId,
      selection,
      ...(authorizationProjectId ? { authorizationProjectId } : {}),
      ...(workspaceResource ? { workspaceResource } : {}),
    });
    if (sessionId) z.string().uuid().parse(sessionId);
    const current = sessionId
      ? await this.workflow.get(sessionId as SessionId)
      : null;
    if (
      sessionId &&
      (!current ||
        current.deletedAt ||
        current.archived ||
        current.projectId !== projectId)
    )
      throw new Error("Scheduled conversation is unavailable");
    const profile = await this.models.resolve(parsed.selection.profileId);
    if (
      !profile.enabled ||
      profile.purpose === "embedding" ||
      ![profile.defaultModel, ...profile.models].includes(
        parsed.selection.model,
      )
    )
      throw new Error("Scheduled model is unavailable");
    validateSelectionReasoning(profile, parsed.selection);
    const binding = current?.workspaceBinding?.resourceId;
    if (binding && workspaceResource && binding !== workspaceResource)
      throw new Error(
        "Conversation workspace changed; choose its current workspace before continuing",
      );
    const resource = binding ?? workspaceResource;
    if (resource) await this.resources().resolve(resource);
    return {
      ...(parsed.projectId ? { projectId: parsed.projectId } : {}),
      sessionId: parsed.sessionId,
      selection: parsed.selection,
      ...(parsed.authorizationProjectId
        ? { authorizationProjectId: parsed.authorizationProjectId }
        : {}),
      ...(resource ? { workspaceResource: resource } : {}),
    };
  }
  async prepare(
    owner: string,
    input: RunExecutionTarget,
    title: string,
    fresh: boolean,
    raw?: ScheduledTaskSource,
  ): Promise<RunExecutionTarget> {
    const target = targetSchema.parse(input);
    z.boolean().parse(fresh);
    z.string().parse(title);
    const source = raw ? sourceSchema.parse(raw) : undefined;
    if (
      source?.presentation !== undefined &&
      !presentationSchema.safeParse(source.presentation).success
    )
      throw new Error("Invalid task conversation presentation");
    if (
      source &&
      !source.workspace &&
      (source.baseCommit !== undefined ||
        source.baseBranch !== undefined ||
        source.checkout !== undefined ||
        source.includeLocalChanges !== undefined)
    )
      throw new Error("Worktree options require an isolated task workspace");
    if (source?.workspace && !source.checkout)
      throw new Error("Explicit worktree checkout mode is required");
    const scope = target.authorizationProjectId ?? target.projectId;
    const key = JSON.stringify([
      owner,
      scope,
      source?.taskId ?? target.sessionId,
    ]);
    return this.locked(key, async () => {
      if (source?.reuseSession) {
        const prior = (await this.ownedTasks(owner, scope, source.taskId)).filter(
          (item) => this.sameTask(item.scheduledSource, owner, scope, source.taskId, source.workbenchId),
        );
        if (prior.length > 1)
          throw new Error("Multiple task conversations exist for this identity");
        if (prior[0]) {
          const found = prior[0];
          if (found.archived || found.projectId !== target.projectId ||
            (found.scheduledSource?.originSessionId && found.scheduledSource.originSessionId !== target.sessionId) ||
            found.scheduledSource?.workspace?.released ||
            found.scheduledSource?.baseCommit !== source.baseCommit ||
            (found.scheduledSource?.workspace?.kind ?? undefined) !== source.workspace)
            throw new Error("Task conversation is no longer available in this workspace");
          return this.target(target.projectId, found.id, target.selection,
            target.authorizationProjectId, found.workspaceBinding?.resourceId);
        }
      }
      // Resolve the original conversation before fresh allocation, retaining its resource reference.
      const validated = await this.target(
        target.projectId,
        target.sessionId,
        target.selection,
        target.authorizationProjectId,
        target.workspaceResource,
      );
      let isolated: WorktreeResource | undefined;
      if (source?.workspace) {
        if (!validated.workspaceResource)
          throw new Error(
            "Choose a registered repository workspace before preparing an isolated task",
          );
        let repositoryResource = validated.workspaceResource;
        for (const item of await this.ownedTasks(owner, scope, source.taskId)) {
          const prior = item.scheduledSource!;
          if (
            prior.workbenchId !== source.workbenchId ||
            prior.baseCommit !== source.baseCommit
          )
            throw new Error(
              "Task workspace belongs to another workbench or base revision",
            );
          if (prior.workspace?.released)
            throw new Error("Task workspace was released and cannot be reused");
          if (prior.workspace?.worktreeId) {
            const previous = await this.backend().get(
              prior.workspace.worktreeId,
            );
            if (!previous || previous.released)
              throw new Error("Task worktree is unavailable or released");
            if (
              repositoryResource !== previous.resourceId &&
              repositoryResource !== previous.repositoryResource
            )
              throw new Error(
                "Task repository resource changed; use its original repository",
              );
            repositoryResource = previous.repositoryResource;
          }
        }
        const backend = this.backend();
        const scopedBackend = scope
          ? backend.withScope({ projectId: scope })
          : backend;
        isolated = await scopedBackend.allocate({
          repositoryResource,
          key: JSON.stringify([owner, scope, source.taskId]),
          checkout: source.checkout!,
          ...(source.baseCommit ? { baseCommit: source.baseCommit } : {}),
          ...(source.baseBranch ? { baseBranch: source.baseBranch } : {}),
          ...(source.includeLocalChanges !== undefined
            ? { includeLocalChanges: source.includeLocalChanges }
            : {}),
        });
      }
      const current =
        !fresh && validated.sessionId
          ? await this.workflow.get(validated.sessionId as SessionId)
          : null;
      if (
        current &&
        source &&
        !this.sameTask(
          current.scheduledSource,
          owner,
          scope,
          source.taskId,
          source.workbenchId,
        )
      )
        throw new Error("Scheduled conversation is not owned by this task");
      const conversation =
        current ?? (await this.workflow.create(target.projectId));
      return this.run.withIdleSessions([conversation.id], async () => {
        const resource = isolated
          ? { id: isolated.resourceId, path: isolated.path }
          : validated.workspaceResource
            ? await this.resources().resolve(validated.workspaceResource)
            : await this.resources().allocate();
        const actual = await this.workflow.get(conversation.id);
        if (!actual || actual.deletedAt)
          throw new Error(
            "Task conversation was deleted; choose another target",
          );
        if (
          actual.workspaceBinding &&
          actual.workspaceBinding.resourceId !== resource.id
        )
          throw new Error(
            "Task conversation workspace changed before preparation completed",
          );
        if (!actual.workspaceBinding)
          await this.workflow.setWorkspaceBinding(
            conversation.id,
            conversation.projectId,
            { resourceId: resource.id, path: resource.path },
          );
        if (!current)
          await this.workflow.update(conversation.id, {
            title: title.trim() || "Scheduled task",
          });
        if (source) {
          const retained = isolated
            ? taskWorkspace(isolated)
            : actual.scheduledSource?.workspace;
          const saved: NonNullable<Source> = {
            owner,
            taskId: source.taskId,
            workbenchId: source.workbenchId,
            ...(actual.scheduledSource?.originSessionId ? { originSessionId: actual.scheduledSource.originSessionId } :
              fresh && validated.sessionId && validated.sessionId !== conversation.id ? { originSessionId: validated.sessionId } : {}),
            ...(scope ? { projectId: scope } : {}),
            ...(retained ? { workspace: retained } : {}),
            ...(source.baseCommit ? { baseCommit: source.baseCommit } : {}),
            ...(source.conversationMode ||
            actual.scheduledSource?.conversationMode
              ? {
                  conversationMode:
                    source.conversationMode ??
                    actual.scheduledSource!.conversationMode!,
                }
              : {}),
            ...(source.presentation
              ? {
                  presentation: presentationSchema.parse(
                    source.presentation,
                  ) as import("./domain").TaskSourcePresentation,
                }
              : {}),
          };
          await this.workflow.setScheduledSource(conversation.id, saved);
        }
        return {
          ...validated,
          sessionId: conversation.id,
          workspaceResource: resource.id,
        };
      });
    });
  }
  private sameTask(
    source: Source,
    owner: string,
    scope: string | undefined,
    task: string,
    workbench: string,
  ) {
    return (
      !!source &&
      source.owner === owner &&
      source.projectId === scope &&
      source.taskId === task &&
      source.workbenchId === workbench
    );
  }
  private async ownedTasks(
    owner: string,
    scope: string | undefined,
    taskId: string,
  ) {
    const entries = await this.workflow.catalog(),
      values = await Promise.all(
        entries.map((item) => this.workflow.get(item.id)),
      );
    return values.filter(
      (item): item is NonNullable<typeof item> =>
        !!item &&
        !item.deletedAt &&
        item.scheduledSource?.owner === owner &&
        item.scheduledSource.projectId === scope &&
        item.scheduledSource.taskId === taskId,
    );
  }
  async manage(
    owner: string,
    input: RunExecutionTarget,
    operation: "archive" | "inspect" | "branch",
    name?: string,
  ) {
    const target = targetSchema.parse(input),
      current = await this.workflow.get(target.sessionId as SessionId),
      source = current?.scheduledSource,
      scope = target.authorizationProjectId ?? target.projectId;
    if (
      !current ||
      current.deletedAt ||
      current.projectId !== target.projectId ||
      !source ||
      source.owner !== owner ||
      source.projectId !== scope ||
      !source.workspace?.worktreeId
    )
      throw new Error("Task workspace is not owned by this caller and scope");
    return this.locked(
      JSON.stringify([owner, scope, source.taskId]),
      async () => {
        const owned = await this.ownedTasks(owner, scope, source.taskId);
        if (
          !owned.length ||
          owned.some(
            (item) =>
              item.scheduledSource!.workbenchId !== source.workbenchId ||
              item.scheduledSource!.workspace?.worktreeId !==
                source.workspace!.worktreeId,
          )
        )
          throw new Error("Task workspace ownership changed; reload the task");
        const backend = this.backend(),
          id = source.workspace!.worktreeId!;
        if (operation === "inspect") return backend.inspect(id);
        return this.run.withIdleSessions(
          owned.map((item) => item.id),
          async () => {
            const resource = await backend.get(id);
            if (!resource)
              throw new Error(
                "Task worktree is unavailable; enable its original provider",
              );
            if (operation === "archive") {
              const result = resource.released
                ? resource.branch
                  ? { branch: resource.branch }
                  : {}
                : await backend.archive(id);
              const updated = {
                ...taskWorkspace(resource),
                ...result,
                ...(result.branch ? { checkout: "branch" as const } : {}),
                released: true as const,
              };
              for (const item of owned)
                await this.workflow.setScheduledSource(item.id, {
                  ...item.scheduledSource!,
                  workspace: updated,
                });
              return result;
            }
            if (resource.released)
              throw new Error(
                "Task worktree was released and cannot be reused",
              );
            const updated = await backend.createBranch(
              id,
              z.string().min(1).parse(name),
            );
            for (const item of owned)
              await this.workflow.setScheduledSource(item.id, {
                ...item.scheduledSource!,
                workspace: taskWorkspace(updated),
              });
            return taskWorkspace(updated);
          },
        );
      },
    );
  }
}
function taskWorkspace(resource: WorktreeResource): ScheduledTaskWorkspace {
  const {
    key: _key,
    repositoryResource: _repository,
    id,
    ...workspace
  } = resource;
  return { ...workspace, worktreeId: id };
}
