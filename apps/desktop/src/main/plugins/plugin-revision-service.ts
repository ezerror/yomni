import type { RevisionFiles } from "@yomni/contracts";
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
    > &
      Partial<Pick<PluginService, "deployRevision" | "openPlugin">>,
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
        record: import("@yomni/contracts").PluginRevision,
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
  async read(id: string) {
    return {
      revision: await this.store.get(id),
      sources: await this.store.sources(id),
    };
  }
  async deploy(
    id: string,
    context: import("@yomni/contracts").ToolContext,
    open = true,
  ) {
    if (!this.plugins.deployRevision)
      throw new Error(
        "Update the plugin platform to install generated plugins",
      );
    const artifact = await this.store.verifiedArtifact(id);
    const record = await this.store.get(id);
    const directory = await this.preparation.prepare(
      artifact,
      record.artifactDigest!,
      context.signal,
    );
    await this.plugins.deployRevision(
      record.pluginId,
      directory,
      { id, digest: record.artifactDigest! },
      context.signal,
    );
    let opened = false;
    // A closed view does not undo a successful installation; it can be opened from the normal panel menu.
    if (open && this.plugins.openPlugin) {
      try {
        opened = await this.plugins.openPlugin(record.pluginId, context);
      } catch (error) {
        console.warn("Generated plugin installed; panel could not open", error);
      }
    }
    return {
      pluginId: record.pluginId,
      revisionId: id,
      enabled: true as const,
      opened,
    };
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
    command: import("@yomni/contracts").RevisionCommand,
    context: import("@yomni/contracts").ToolContext,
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
