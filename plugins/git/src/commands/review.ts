import { createTwoFilesPatch } from "diff";
import type { PluginCommandExecution } from "@yomni/plugin-sdk";
import { createScopedReadCache } from "@yomni/plugin-sdk";
import { join } from "@yomni/plugin-sdk/workspace-path";
import { execute, lstat, withCommands } from "../adapters/host";
import {
  WorkspaceChangeReview,
  type ChangeReview,
  type ChangedFile,
} from "../run-changes";
import { git, inspectRepository } from "../git-backend";
import { reviewOptions, type ReviewScope } from "../review-scopes";
import type { ProjectRepositories } from "../project-repositories";
export interface ReviewInput {
  revalidate?: boolean;
  repositoryId?: string;
  scope?: ReviewScope;
  path?: string;
  runId?: string;
  view?: "preview";
}
function artifactPage(files: ChangedFile[]): string | undefined {
  const pages = files.filter(
    (file) =>
      file.status !== "deleted" &&
      typeof file.after === "string" &&
      file.after.length > 0 &&
      /\.html?$/i.test(file.path),
  );
  if (pages.length === 1) return pages[0]?.path;
  const entries = pages.filter((file) =>
    /(?:^|\/)index\.html?$/i.test(file.path),
  );
  return entries.length === 1 ? entries[0]?.path : undefined;
}
export class ReviewCommands {
  constructor(private readonly changes: WorkspaceChangeReview, private readonly repositories?: ProjectRepositories) {}
  // The plugin instance owns this cache. Only the default worktree data
  // crosses sessions; never share history, request bindings or patch inputs.
  private readonly worktrees = createScopedReadCache<Awaited<ReturnType<ReviewCommands["loadWithReview"]>>["data"]>({
    maxEntries: 6, maxBytes: 12 * 1024 * 1024, ttlMs: 30_000,
    size: value => JSON.stringify(value).length * 2,
  });

  cacheStats() { return this.worktrees.stats(); }
  dispose() { this.worktrees.clear(); }

  async open(execution: PluginCommandExecution, input: ReviewInput = {}) {
    const requestedPath = input.path;
    const { context, request } = execution;
    const workspace = context.workspacePath;
    const project = context.projectId;
    if (!workspace || !project || (request.resource && request.resource !== "{}"))
      return this.fresh(input, execution);
    return withCommands(execution.command, async () => {
      const revision = async (): Promise<{ path: string; revision: string } | undefined> => {
        try {
          const version = await execute("yomni.fs.read", { operation: "treeRevision", path: workspace });
          if (typeof version?.revision === "string" && version.revision && typeof version.path === "string")
            return version;
        } catch {
          // Unsupported on legacy hosts. Never treat a failed read as an unchanged tree.
          context.signal.throwIfAborted();
        }
      };
      const before = await revision();
      if (!before) return this.fresh(input, execution);
      const scope = { level: "project" as const, project, workspace: before.path };
      const changed = new Error("Workspace changed during review");
      let producer = false;
      const snapshot = this.worktrees.read(scope, "uncommitted", before.revision, async () => {
        producer = true;
        // A linked checkout can have refs and index outside the observed tree.
        const metadata = await lstat(join(before.path, ".git")).catch(() => undefined);
        if (!metadata?.isDirectory() || metadata.isSymbolicLink()) throw changed;
        const { data, root } = await this.loadWithReview({}, execution, true);
        if (!root || root !== before.path || !data.git || data.gitError || data.runId ||
            data.scope.kind !== "uncommitted" || data.incomplete) throw changed;
        return data;
      });
      const [data, history] = await Promise.all([
        snapshot.catch(error => {
          context.signal.throwIfAborted();
          if (producer && error !== changed) throw error;
          return undefined;
        }),
        this.changes.history(context),
      ]);
      context.signal.throwIfAborted();
      if (!data) return this.fresh(input, execution);
      const after = await revision();
      context.signal.throwIfAborted();
      if (after?.revision !== before.revision || after.path !== before.path)
        return this.fresh(input, execution);
      const selected = requestedPath && requestedPath !== data.selected?.path
        ? data.overview?.find(file => file.path === requestedPath)
        : data.selected;
      if (requestedPath && !selected) return this.fresh(input, execution);
      return {
        ...data,
        ...(selected ? { selected } : {}),
        turns: history.map(({ runId, recordedAt, files }) => ({ runId, recordedAt, files })),
      };
    });
  }

  async card(input: ReviewInput, execution: PluginCommandExecution) {
    if (!input.runId) throw new Error("Missing turn resource");
    const review = await this.changes.load(execution.context, input.runId);
    execution.context.signal.throwIfAborted();
    const summary = this.changes.summary(review);
    const artifact = artifactPage(review.files);
    return { ...summary, runId: review.runId, ...(artifact ? { artifact } : {}) };
  }
  /** Hover only reads the captured turn; it never queries the working tree. */
  async preview(input: ReviewInput, execution: PluginCommandExecution) {
    if (!input.runId || !input.path)
      throw new Error("Missing preview resource");
    const review = await this.changes.load(execution.context, input.runId);
    execution.context.signal.throwIfAborted();
    const file = review.files.find((item) => item.path === input.path);
    if (!file) return { preview: true };
    const {
      beforeImage: _beforeImage,
      afterImage: _afterImage,
      ...selected
    } = file;
    const text = (file.before ?? "") + (file.after ?? "");
    if (text.length > 300_000 || text.split("\n").length > 6_000) {
      return {
        preview: true,
        selected: {
          path: file.path,
          added: file.added,
          removed: file.removed,
          status: file.status,
          unavailable: "large",
        },
      };
    }
    return { preview: true, selected };
  }
  async load(input: ReviewInput, execution: PluginCommandExecution) {
    if (input.revalidate && input.scope?.kind === "uncommitted" && !input.runId &&
        !input.repositoryId && !input.view && !input.scope.ref)
      return this.open(execution, input);
    if (input.scope?.kind === "uncommitted" && !input.path && !input.runId) {
      const { projectId, workspacePath } = execution.context;
      if (projectId && workspacePath)
        this.worktrees.invalidate({ level: "project", project: projectId, workspace: workspacePath }, "uncommitted");
    }
    return this.fresh(input, execution);
  }
  private async fresh(input: ReviewInput, execution: PluginCommandExecution) {
    return (await this.loadWithReview(input, execution)).data;
  }
  private loadWithReview(input: ReviewInput, execution: PluginCommandExecution, projectOnly = false) {
    return withCommands(execution.command, async () => {
      const context = execution.context;
      const resource = execution.request.resource
        ? (JSON.parse(execution.request.resource) as ReviewInput)
        : {};
      const runId = input.runId ?? resource.runId;
      let resourcePath =
        !input.runId || input.runId === resource.runId
          ? resource.path
          : undefined;
      // Reuse repository discovery within this request only; never cache authorization.
      let gitError = false;
      const failedGit = (cause: unknown) => {
        context.signal.throwIfAborted();
        if (!/not a git repository/i.test(String(cause))) {
          gitError = true;
          console.warn("Review Git discovery failed", cause);
        }
        return undefined;
      };
      // Session history is independent of repository discovery. Neither read
      // authorizes Git commands before the workspace root has been verified.
      const historyPending = projectOnly ? Promise.resolve([]) : this.changes.history(context);
      void historyPending.catch(() => {});
      const repositoryId = resource.repositoryId;
      const repository = repositoryId && this.repositories
        ? { root: await this.repositories.resolve(repositoryId, context), head: undefined }
        : await inspectRepository(context).catch(failedGit);
      const root = repository?.root;
      const optionsPending = root
        ? reviewOptions(context, root).catch(failedGit)
        : Promise.resolve(undefined);
      void optionsPending.catch(() => {});
      // Only branch/commit comparisons require refs before loading data.
      const options =
        input.scope?.kind === "branch" || input.scope?.kind === "commit"
          ? await optionsPending
          : undefined;
      context.signal.throwIfAborted();
      let scope = input.scope ?? {
        kind: runId || !root ? "turn" : "uncommitted",
      };
      if (scope.kind === "branch" && !scope.ref && options?.defaultTargetBranch)
        scope = { kind: "branch", ref: options.defaultTargetBranch };
      const additions = new Map<string, ChangedFile>();
      let review: ChangeReview =
        scope.kind === "branch" && !scope.ref
          ? {
              projectId: context.projectId,
              sessionId: context.sessionId,
              runId: "",
              files: [],
              added: 0,
              removed: 0,
            }
          : scope.kind === "turn"
            ? ((runId
                ? await this.changes.load(context, runId)
                : await this.changes.latest(context, repositoryId)) ?? {
                projectId: context.projectId,
                sessionId: context.sessionId,
                runId: "",
                files: [],
                added: 0,
                removed: 0,
              })
            : await this.changes.current(context, scope, root, options, repository?.head, additions);
      if (scope.kind === "turn" && repositoryId) {
        const files=review.files.filter(file=>(file.repositoryId??".")===repositoryId).map(file=>({...file,path:file.repositoryPath??file.path}));
        review={...review,files,added:files.reduce((n,f)=>n+f.added,0),removed:files.reduce((n,f)=>n+f.removed,0)};
      }
      if (!resourcePath && resource.view === "preview" && runId === review.runId && runId === resource.runId) {
        resourcePath = artifactPage(review.files) ?? review.files.find(file => file.status !== "deleted" && /\.(md|markdown)$/i.test(file.path))?.path;
      }
      const requested = input.path ?? resourcePath;
      const initial = review.files.find(file => file.path === requested) ?? review.files[0];
      const path = initial?.path;
      const small = review.files.length <= 8;
      // Materialize each file at most once in this request.
      const pending = new Map<
        string,
        ReturnType<WorkspaceChangeReview["currentFile"]>
      >();
      const batch = root && !review.runId
        ? this.changes.overviewBlobs(
            context, root, review.baseHead, small ? review.files : initial ? [initial] : [],
          )
        : undefined;
      const loadFile = (path: string) => {
        const addition = additions.get(path);
        if (addition) return Promise.resolve(addition);
        let file = pending.get(path);
        if (!file) {
          file = this.changes.currentFile(context, review, path, root, batch);
          pending.set(path, file);
        }
        return file;
      };
      const [selectedFile, contents] = await Promise.all([
        path ? loadFile(path) : undefined,
        small
          ? review.runId
            ? review.files
            : Promise.all(review.files.map((file) => loadFile(file.path)))
          : undefined,
      ]);
      let selected = selectedFile;
      if (
        selected &&
        Buffer.byteLength(JSON.stringify(selected)) > 6 * 1024 * 1024
      ) {
        const { beforeImage, afterImage, ...metadata } = selected;
        selected = { ...metadata, unavailable: "budget" };
      }
      const complete = (
        contents as (ChangedFile | undefined)[] | undefined
      )?.filter((file): file is ChangedFile => !!file);
      const overview =
        complete &&
        complete.reduce(
          (sum, file) =>
            sum +
            Buffer.byteLength(file.before ?? "") +
            Buffer.byteLength(file.after ?? "") +
            Buffer.byteLength(file.beforeImage ?? "") +
            Buffer.byteLength(file.afterImage ?? ""),
          0,
        ) <=
          2 * 1024 * 1024
          ? complete
          : undefined;
      const [resolvedOptions, history] = await Promise.all([
        options ?? optionsPending,
        historyPending,
      ]);
      context.signal.throwIfAborted();
      const data = {
        ...(repositoryId && root ? {repositoryId, fileBase:root} : {}),
        mode: review.runId ? "turn" : "workspace",
        ...(resourcePath
          ? { navigation: { path: resourcePath, ...(resource.view ? { view: resource.view } : {}) } }
          : {}),
        runId: review.runId,
        recordedAt: review.recordedAt,
        turns: history.filter(turn=>!repositoryId || (turn.repositories?.[repositoryId] ?? (repositoryId==="." ? turn.files:0))>0).map(({ runId, recordedAt, files, repositories }) => ({
          runId,
          recordedAt,
          files:repositoryId ? repositories?.[repositoryId]??files : files,
        })),
        scope,
        ...(resolvedOptions ? { git: resolvedOptions } : {}),
        ...(gitError ? { gitError: true } : {}),
        ...(overview ? { overview } : {}),
        files: review.files.map(
          ({ before, after, beforeImage, afterImage, ...file }) => file,
        ),
        added: review.added,
        removed: review.removed,
        incomplete: review.incomplete,
        ...(selected ? { selected } : {}),
      };
      return { data, review, root };
    });
  }
  async patch(input: ReviewInput, execution: PluginCommandExecution) {
    const { data, review, root } = await this.loadWithReview(input, execution);
    const file = data.selected;
    if (!file || file.path !== input.path || file.unavailable)
      throw new Error("No patch available for this file");
    const oldPath = file.oldPath;
    const base = review.baseHead;
    const target = review.targetRef;
    const patch = root && oldPath
      ? await withCommands(execution.command, () =>
          git(root, [
            "diff", "--binary", "--no-ext-diff", "--no-textconv",
            "--find-renames", "--find-copies", "--diff-filter=CR",
            ...(target === "INDEX" ? ["--cached"] : []),
            ...(base && base !== "INDEX" ? [base] : []),
            ...(target && target !== "INDEX" ? [target] : []),
            "--", oldPath, file.path,
          ], execution.context.signal),
        )
      : createTwoFilesPatch(
          file.status === "added" ? "/dev/null" : `a/${file.path}`,
          file.status === "deleted" ? "/dev/null" : `b/${file.path}`,
          file.before ?? "",
          file.after ?? "",
        );
    if (!patch) throw new Error("No patch available for this file");
    if (Buffer.byteLength(patch) > 1024 * 1024)
      throw new Error("Patch is too large to copy");
    execution.context.signal.throwIfAborted();
    return { patch };
  }
}
