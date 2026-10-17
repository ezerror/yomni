import { createTwoFilesPatch } from "diff";
import type { PluginCommandExecution } from "@pal/plugin-sdk";
import { withCommands } from "../adapters/host";
import { WorkspaceChangeReview, type ChangeReview } from "../run-changes";
import { repository } from "../git-backend";
import { reviewOptions, type ReviewScope } from "../review-scopes";
export interface ReviewInput {
  scope?: ReviewScope;
  path?: string;
  runId?: string;
}
export class ReviewCommands {
  constructor(private readonly changes: WorkspaceChangeReview) {}
  load(input: ReviewInput, execution: PluginCommandExecution) {
    return withCommands(execution.commands, async () => {
      const context = execution.context;
      const resource = execution.request.resource
        ? (JSON.parse(execution.request.resource) as ReviewInput)
        : {};
      const runId = input.runId ?? resource.runId;
      // Reuse repository discovery within this request only; never cache authorization.
      const root = await repository(context).catch(() => undefined);
      const options = await reviewOptions(context, root);
      context.signal.throwIfAborted();
      let scope = input.scope ?? {
        kind: runId || !options ? "turn" : "uncommitted",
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
      const complete = contents?.filter(
        (file): file is NonNullable<typeof file> => !!file,
      );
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
      context.signal.throwIfAborted();
      return {
        mode: review.runId ? "turn" : "workspace",
        runId: review.runId,
        scope,
        ...(options ? { git: options } : {}),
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
