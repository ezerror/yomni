import { createTwoFilesPatch } from "diff";
import type { PluginCommandExecution } from "@anypal/plugin-sdk";
import { withCommands } from "../adapters/host";
import {
  WorkspaceChangeReview,
  type ChangeReview,
  type ChangedFile,
} from "../run-changes";
import { repository } from "../git-backend";
import { reviewOptions, type ReviewScope } from "../review-scopes";
export interface ReviewInput {
  scope?: ReviewScope;
  path?: string;
  runId?: string;
}
export class ReviewCommands {
  constructor(private readonly changes: WorkspaceChangeReview) {}
  async card(input: ReviewInput, execution: PluginCommandExecution) {
    if (!input.runId) throw new Error("Missing turn resource");
    const review = await this.changes.load(execution.context, input.runId);
    execution.context.signal.throwIfAborted();
    const summary = this.changes.summary(review);
    // These reserved paths belonged to legacy generated-image artifacts.
    const files = summary.files.filter(
      (file) =>
        !/^generated-images\/[0-9a-f-]{36}\/(?:image\.(?:png|jpg)|metadata\.json)$/.test(
          file.path.replaceAll("\\", "/"),
        ),
    );
    return {
      ...summary,
      runId: review.runId,
      files,
      added: files.reduce((total, file) => total + file.added, 0),
      removed: files.reduce((total, file) => total + file.removed, 0),
    };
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
  load(input: ReviewInput, execution: PluginCommandExecution) {
    return withCommands(execution.command, async () => {
      const context = execution.context;
      const resource = execution.request.resource
        ? (JSON.parse(execution.request.resource) as ReviewInput)
        : {};
      const runId = input.runId ?? resource.runId;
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
      const root = await repository(context).catch(failedGit);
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
      const review: ChangeReview =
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
                : await this.changes.latest(context)) ?? {
                projectId: context.projectId,
                sessionId: context.sessionId,
                runId: "",
                files: [],
                added: 0,
                removed: 0,
              })
            : await this.changes.current(context, scope, root, options);
      const requested = input.path ?? resource.path;
      const path = review.files.some((file) => file.path === requested)
        ? requested
        : review.files[0]?.path;
      // Materialize each file at most once in this request.
      const pending = new Map<
        string,
        ReturnType<WorkspaceChangeReview["currentFile"]>
      >();
      const loadFile = (path: string) => {
        let file = pending.get(path);
        if (!file) {
          file = this.changes.currentFile(context, review, path, root);
          pending.set(path, file);
        }
        return file;
      };
      const [selectedFile, contents] = await Promise.all([
        path ? loadFile(path) : undefined,
        review.files.length <= 8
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
      const resolvedOptions = options ?? (await optionsPending);
      context.signal.throwIfAborted();
      return {
        mode: review.runId ? "turn" : "workspace",
        ...(resource.path ? { navigation: { path: resource.path } } : {}),
        runId: review.runId,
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
    });
  }
  async patch(input: ReviewInput, execution: PluginCommandExecution) {
    const review = await this.load(input, execution);
    const file = review.selected;
    if (!file || file.path !== input.path || file.unavailable)
      throw new Error("No patch available for this file");
    const patch = createTwoFilesPatch(
      file.status === "added" ? "/dev/null" : `a/${file.path}`,
      file.status === "deleted" ? "/dev/null" : `b/${file.path}`,
      file.before ?? "",
      file.after ?? "",
    );
    if (Buffer.byteLength(patch) > 1024 * 1024)
      throw new Error("Patch is too large to copy");
    execution.context.signal.throwIfAborted();
    return { patch };
  }
}
