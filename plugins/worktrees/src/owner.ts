import { randomUUID } from "node:crypto";
import { stat } from "@yomni/plugin-sdk/workspace-fs";
import type {
  ServiceCallContext,
  ServiceCallScope,
  ServiceHandle,
} from "@yomni/contracts/plugin";
import type {
  WorktreeAllocateInput,
  WorktreeResource,
  WorktreeStatus,
} from "@yomni/contracts/worktrees";
import { WorkspaceResourceClient } from "@yomni/plugin-sdk/workspace-resources";
import { gitWorktreeBackend } from "./git-worktree-backend";
import { WorktreeStore, type WorktreeRecord } from "./store";
import type { GitWorkspaceBackend, GitWorkspaceRequest } from "./backend";

/** Git, directory identity and recovery receipts belong to this owner, without task/project knowledge. */
export class WorktreesOwner {
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly resources: WorkspaceResourceClient;
  constructor(
    private readonly store: WorktreeStore,
    private readonly root: string,
    handles: {
      resources: ServiceHandle;
      leases: ServiceHandle;
      removals: ServiceHandle;
    },
    private readonly projectRoot?: (
      projectId: string | undefined,
      workspace: string,
      signal: AbortSignal,
    ) => Promise<string | undefined>,
  ) {
    this.resources = new WorkspaceResourceClient(
      handles.resources,
      handles.leases,
      handles.removals,
    );
  }
  initialize() {
    return this.store.initialize();
  }
  private scope(context: ServiceCallContext): ServiceCallScope {
    return {
      ...(context.projectId ? { projectId: context.projectId } : {}),
      ...(context.sessionId ? { sessionId: context.sessionId } : {}),
      signal: context.signal,
    };
  }
  private locked<T>(key: string, action: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(action);
    this.locks.set(key, current);
    void current
      .finally(() => {
        if (this.locks.get(key) === current) this.locks.delete(key);
      })
      .catch(() => {});
    return current;
  }
  private record(id: string, context: ServiceCallContext): WorktreeRecord {
    const record = this.store
      .records()
      .find((entry) => entry.id === id && entry.owner === context.caller);
    if (!record)
      throw new Error("Choose a worktree owned by this calling plugin");
    return record;
  }
  private view(record: WorktreeRecord): WorktreeResource {
    if (
      !record.resourceId ||
      record.state === "allocating" ||
      record.state === "archiving"
    )
      throw new Error(
        "Worktree allocation or release is incomplete; inspect its owner before retrying",
      );
    return {
      kind: "git-worktree",
      path: record.workspace.path,
      baseCommit: record.workspace.baseCommit,
      checkout: record.workspace.checkout,
      ...(record.workspace.baseBranch
        ? { baseBranch: record.workspace.baseBranch }
        : {}),
      ...(record.workspace.branch ? { branch: record.workspace.branch } : {}),
      id: record.id,
      repositoryResource: record.request.repositoryResource,
      resourceId: record.resourceId,
      key: record.request.key,
      ...(record.state === "released" ? { released: true } : {}),
    };
  }
  private async repository<T>(
    id: string,
    context: ServiceCallContext,
    action: (
      backend: GitWorkspaceBackend,
      root: string | undefined,
    ) => Promise<T>,
    root?:
      | string
      | ((
          workspace: string,
          signal: AbortSignal,
        ) => Promise<string | undefined>),
  ): Promise<T> {
    const scope = this.scope(context),
      value = await this.resources.resolve(id, scope),
      lease = await this.resources.acquire(id, scope);
    try {
      lease.assertActive();
      const signal = AbortSignal.any([context.signal, lease.signal]);
      const selected =
        typeof root === "function" ? await root(value.path, signal) : root;
      signal.throwIfAborted();
      const backend = gitWorktreeBackend(
        this.root,
        value.path,
        signal,
        selected,
      );
      const result = await action(backend, selected);
      lease.assertActive();
      return result;
    } finally {
      lease.release();
    }
  }
  available(repositoryResource: string, context: ServiceCallContext) {
    return this.repository(repositoryResource, context, (backend) =>
      backend.available(repositoryResource),
    );
  }
  allocate(
    input: WorktreeAllocateInput,
    context: ServiceCallContext,
  ): Promise<WorktreeResource> {
    return this.locked(
      JSON.stringify([context.caller, input.key]),
      async () => {
        context.signal.throwIfAborted();
        const request: GitWorkspaceRequest = {
          ...input,
          owner: context.caller,
        };
        let record = this.store
          .records()
          .find(
            (entry) =>
              entry.owner === context.caller && entry.request.key === input.key,
          );
        if (
          record &&
          (record.request.repositoryResource !== input.repositoryResource ||
            record.request.checkout !== input.checkout ||
            (input.baseCommit &&
              record.request.baseCommit !== input.baseCommit) ||
            record.request.baseBranch !== input.baseBranch ||
            !!record.request.includeLocalChanges !==
              !!input.includeLocalChanges)
        )
          throw new Error(
            "This worktree key is already bound to a different repository or checkout; use its original resource",
          );
        if (record?.state === "released")
          throw new Error(
            "This worktree was released; choose a new worktree key",
          );
        return this.repository(
          input.repositoryResource,
          context,
          async (backend, root) => {
            if (record?.state === "active") {
              await backend.inspect(
                record.request as GitWorkspaceRequest,
                record.workspace,
              );
              return this.view(record);
            }
            if (record?.state === "archiving")
              throw new Error(
                "Worktree release is incomplete; complete or retry its archive before allocating it again",
              );
            if (!record) {
              const prepared = await backend.prepare(request);
              record = {
                id: randomUUID(),
                owner: context.caller,
                request: { ...request, baseCommit: prepared.baseCommit },
                workspace: { ...prepared, checkout: input.checkout },
                ...(root ? { root } : {}),
                state: "allocating",
              };
              await this.store.save(record);
            }
            const exists = await stat(record.workspace.path).then(
              () => true,
              (error: unknown) => {
                if (
                  error &&
                  typeof error === "object" &&
                  "code" in error &&
                  error.code === "ENOENT"
                )
                  return false;
                throw error;
              },
            );
            if (exists) {
              const status = await backend.inspect(
                record.request as GitWorkspaceRequest,
                record.workspace,
              );
              if (
                record.request.includeLocalChanges ||
                status.dirty ||
                status.head !== record.workspace.baseCommit ||
                status.branch !== record.workspace.branch
              )
                throw new Error(
                  "An interrupted worktree contains unconfirmed state; preserve and inspect it before retrying",
                );
            } else {
              const workspace = await backend.allocate(
                record.request as GitWorkspaceRequest,
              );
              record = {
                ...record,
                workspace: {
                  ...workspace,
                  baseCommit: record.workspace.baseCommit,
                  checkout: input.checkout,
                },
              };
            }
            context.signal.throwIfAborted();
            const resource = await this.resources.register(
              { path: record.workspace.path },
              this.scope(context),
            );
            record = { ...record, resourceId: resource.id, state: "active" };
            await this.store.save(record);
            return this.view(record);
          },
          record
            ? record.root
            : async (workspace, signal) =>
                this.projectRoot?.(context.projectId, workspace, signal),
        );
      },
    );
  }
  async get(
    id: string,
    context: ServiceCallContext,
  ): Promise<WorktreeResource | null> {
    const record = this.store
      .records()
      .find((entry) => entry.id === id && entry.owner === context.caller);
    return record ? this.view(record) : null;
  }
  inspect(id: string, context: ServiceCallContext): Promise<WorktreeStatus> {
    const record = this.record(id, context);
    if (record.state !== "active")
      return Promise.reject(new Error("Choose an active worktree to inspect"));
    return this.repository(
      record.request.repositoryResource,
      context,
      (backend) =>
        backend.inspect(
          record.request as GitWorkspaceRequest,
          record.workspace,
        ),
      record.root,
    );
  }
  createBranch(
    id: string,
    name: string,
    context: ServiceCallContext,
  ): Promise<WorktreeResource> {
    const owned = this.record(id, context);
    return this.locked(
      JSON.stringify([context.caller, owned.request.key]),
      async () => {
        let record = this.record(id, context);
        if (record.state !== "active" || !record.resourceId)
          throw new Error("Choose an active worktree before creating a branch");
        const reservation = await this.resources.reserveRemoval(
          record.resourceId,
          this.scope(context),
        );
        try {
          reservation.assertActive();
          const workspace = await this.repository(
            record.request.repositoryResource,
            context,
            (backend) =>
              backend.createBranch(
                record.request as GitWorkspaceRequest,
                record.workspace,
                name,
              ),
            record.root,
          );
          record = {
            ...record,
            workspace: {
              ...workspace,
              baseCommit: record.workspace.baseCommit,
              checkout: "branch",
            },
          };
          await this.store.save(record);
          return this.view(record);
        } finally {
          reservation.cancel();
        }
      },
    );
  }
  archive(
    id: string,
    context: ServiceCallContext,
  ): Promise<{ branch?: string }> {
    const owned = this.record(id, context);
    return this.locked(
      JSON.stringify([context.caller, owned.request.key]),
      async () => {
        let record = this.record(id, context);
        if (record.state === "released")
          return record.workspace.branch
            ? { branch: record.workspace.branch }
            : {};
        if (!record.resourceId)
          throw new Error(
            "This allocation needs recovery before it can be archived",
          );
        if (
          record.state === "archiving" &&
          (await this.repository(
            record.request.repositoryResource,
            context,
            (backend) =>
              backend.isReleased(
                record.request as GitWorkspaceRequest,
                record.workspace,
              ),
            record.root,
          ))
        ) {
          const registered = (
            await this.resources.list(this.scope(context))
          ).some((resource) => resource.id === record.resourceId);
          if (!registered) {
            record = {
              ...record,
              state: "released",
              workspace: { ...record.workspace, released: true },
            };
            await this.store.save(record);
            return record.workspace.branch
              ? { branch: record.workspace.branch }
              : {};
          }
        }
        const reservation = await this.resources.reserveRemoval(
          record.resourceId,
          this.scope(context),
        );
        try {
          reservation.assertActive();
          const result = await this.repository(
            record.request.repositoryResource,
            context,
            async (backend) => {
              if (
                record.state === "archiving" &&
                (await backend.isReleased(
                  record.request as GitWorkspaceRequest,
                  record.workspace,
                ))
              )
                return record.workspace.branch
                  ? { branch: record.workspace.branch }
                  : {};
              const observed = await backend.inspect(
                record.request as GitWorkspaceRequest,
                record.workspace,
              );
              const { branch: _oldBranch, ...workspace } = record.workspace;
              record = {
                ...record,
                state: "archiving",
                workspace: {
                  ...workspace,
                  ...(observed.branch ? { branch: observed.branch } : {}),
                },
              };
              await this.store.save(record);
              return backend.release(
                record.request as GitWorkspaceRequest,
                record.workspace,
              );
            },
            record.root,
          );
          await reservation.finish();
          record = {
            ...record,
            state: "released",
            workspace: {
              ...record.workspace,
              released: true,
              ...(result.branch ? { branch: result.branch } : {}),
            },
          };
          await this.store.save(record);
          return result;
        } catch (error) {
          // A failed Git command is never a successful archive. Keep the durable receipt for recovery.
          const exists = await stat(record.workspace.path).then(
            () => true,
            () => false,
          );
          if (exists) await this.store.save({ ...record, state: "active" });
          throw error;
        } finally {
          reservation.cancel();
        }
      },
    );
  }
  async close() {
    await Promise.allSettled([...this.locks.values()]);
    await this.store.flush();
  }
}
