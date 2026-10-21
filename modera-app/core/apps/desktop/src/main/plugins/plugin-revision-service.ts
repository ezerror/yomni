import type { RevisionFiles } from "@modera/contracts";
import {
  PluginRevisionStore,
  RevisionError,
  type RevisionBuilder,
} from "./plugin-revisions";
import type { PluginService } from "./plugin-service";
import type { RevisionPreviewRunner } from "./revision-preview";

/** Shared host entry point for UI and future evolution workflow adapters. */
export class PluginRevisionService {
  private queue = Promise.resolve();
  constructor(
    private readonly store: PluginRevisionStore,
    private readonly build: RevisionBuilder,
    private readonly plugins: Pick<
      PluginService,
      "importDirectory" | "replaceRevision" | "setEnabled" | "list"
    >,
    private readonly preparation: {
      prepare(
        directory: string,
        digest: string,
        signal?: AbortSignal,
      ): Promise<string>;
    },
    private readonly previewOptions?: {
      runner: RevisionPreviewRunner;
      confirm: (
        record: import("@modera/contracts").PluginRevision,
        purpose: "preview" | "enable",
      ) => Promise<boolean>;
    },
  ) {}

  prepare(input: { sources: RevisionFiles; parent?: string }) {
    // Bound compiler concurrency; failures do not poison later candidates.
    const result = this.queue.then(() => this.store.prepare(input, this.build));
    this.queue = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  list(pluginId: string) {
    return this.store.list(pluginId);
  }
  previews(id: string) {
    return this.store.previews(id);
  }
  async preview(id: string, signal?: AbortSignal) {
    if (!this.previewOptions)
      throw new RevisionError("INVALID_STATE", "Preview unavailable", false);
    await this.store.verifiedArtifact(id);
    const record = await this.store.get(id);
    if (!(await this.previewOptions.confirm(record, "preview"))) return null;
    signal?.throwIfAborted();
    if ((await this.store.get(id)).artifactDigest !== record.artifactDigest)
      throw new RevisionError(
        "CONFLICT",
        "Candidate changed after confirmation",
        true,
      );
    return this.previewOptions.runner.run(id, record.artifactDigest!, signal);
  }
  async execute(
    command: import("@modera/contracts").RevisionCommand,
    context: import("@modera/contracts").ToolContext,
  ): Promise<unknown> {
    context.signal.throwIfAborted();
    switch (command.action) {
      case "prepare":
        return this.prepare(command);
      case "list":
        return this.list(command.pluginId);
      case "read":
        return {
          revision: await this.store.get(command.revisionId),
          sources: await this.store.sources(command.revisionId),
          previews: await this.store.previews(command.revisionId),
        };
      case "preview":
        return (
          (await this.preview(command.revisionId, context.signal)) ?? {
            cancelled: true,
          }
        );
      case "install":
        await this.install(command.revisionId, context.signal);
        return { installed: command.revisionId, enabled: false };
      case "replace":
        await this.replace(command.revisionId, context.signal);
        return { installed: command.revisionId, enabled: false };
      case "enable":
      case "disable": {
        const record = await this.store.get(command.revisionId);
        const enable = command.action === "enable";
        if (enable) {
          await this.store.verifiedArtifact(record.id);
          if (
            !this.previewOptions ||
            !(await this.previewOptions.confirm(record, "enable"))
          )
            return { cancelled: true };
        }
        context.signal.throwIfAborted();
        await this.plugins.setEnabled(
          record.pluginId,
          context.projectId ?? null,
          enable,
          record.id,
          context.signal,
        );
        return this.plugins
          .list(context.projectId ?? "")
          .plugins.find((item) => item.manifest.id === record.pluginId);
      }
      default:
        throw new Error("Unsupported revision action");
    }
  }
  async install(id: string, signal?: AbortSignal): Promise<void> {
    const artifact = await this.store.verifiedArtifact(id);
    const record = await this.store.get(id);
    const directory = await this.preparation.prepare(
      artifact,
      record.artifactDigest!,
      signal,
    );
    await this.plugins.importDirectory(
      directory,
      "plugin",
      {
        id,
        digest: record.artifactDigest!,
      },
      signal,
    );
  }
  async replace(id: string, signal?: AbortSignal): Promise<void> {
    const artifact = await this.store.verifiedArtifact(id);
    const record = await this.store.get(id);
    const directory = await this.preparation.prepare(
      artifact,
      record.artifactDigest!,
      signal,
    );
    await this.plugins.replaceRevision(
      record.pluginId,
      directory,
      {
        id,
        digest: record.artifactDigest!,
      },
      signal,
    );
  }
}
