import { lstat, mkdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import type {
  Conversation,
  PluginArtifactDirectory,
  ToolContext,
} from "@anypal/contracts";

const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return (
    !rel ||
    (!isAbsolute(rel) &&
      rel !== ".." &&
      !rel.startsWith("../") &&
      !rel.startsWith("..\\"))
  );
};
const component = (value: string) => {
  if (
    !/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(value) ||
    /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(value) ||
    /[. ]$/.test(value)
  )
    throw new Error("Invalid artifact scope");
  return value;
};

/** Issues narrow, revocable local roots independently of project file tracking. */
export class ArtifactDirectories {
  private readonly issued = new Map<
    string,
    {
      projectId: string;
      sessionId: string;
      path: string;
      lifetime: AbortSignal;
    }
  >();
  constructor(
    private readonly storageRoot: string,
    private readonly conversation: (
      context: ToolContext,
    ) => Promise<Conversation | null>,
  ) {}
  private async bound(context: ToolContext) {
    context.signal.throwIfAborted();
    const conversation = await this.conversation(context);
    if (
      !context.projectId ||
      !context.sessionId ||
      !conversation ||
      conversation.deletedAt ||
      conversation.id !== context.sessionId ||
      conversation.projectId !== context.projectId
    )
      throw new Error("Bound conversation required for artifact directory");
    return conversation;
  }
  async directory(
    owner: string,
    context: ToolContext,
    lifetime: AbortSignal,
    existingOnly = false,
  ): Promise<PluginArtifactDirectory> {
    lifetime.throwIfAborted();
    const conversation = await this.bound(context);
    const date = new Date(conversation.createdAt);
    if (!Number.isFinite(date.getTime()))
      throw new Error("Invalid conversation date");
    if (!existingOnly) await mkdir(this.storageRoot, { recursive: true });
    const root = await realpath(this.storageRoot);
    let path = root;
    for (const part of [
      component(owner),
      "artifacts",
      String(date.getFullYear()),
      String(date.getMonth() + 1).padStart(2, "0"),
      String(date.getDate()).padStart(2, "0"),
      component(context.sessionId),
      "sources",
    ]) {
      path = join(path, part);
      if (!existingOnly)
        await mkdir(path).catch((error) => {
          if (error.code !== "EEXIST") throw error;
        });
      const info = await lstat(path);
      if (
        !info.isDirectory() ||
        info.isSymbolicLink() ||
        !inside(root, await realpath(path))
      )
        throw new Error("Unsafe artifact directory");
    }
    if (context.workspacePath && !context.workspacePath.startsWith("ssh://")) {
      const workspace = await realpath(context.workspacePath).catch(() =>
        resolve(context.workspacePath!),
      );
      if (inside(workspace, path))
        throw new Error("Artifact directory must be outside the workspace");
    }
    lifetime.throwIfAborted();
    context.signal.throwIfAborted();
    const key = JSON.stringify([owner, context.projectId, context.sessionId]);
    this.issued.set(key, {
      projectId: context.projectId!,
      sessionId: context.sessionId,
      path,
      lifetime,
    });
    return { path: join(path, ".."), writablePath: path };
  }
  async writableRoots(context: ToolContext): Promise<readonly string[]> {
    const matches = [...this.issued.entries()].filter(([key, entry]) => {
      if (entry.lifetime.aborted) {
        this.issued.delete(key);
        return false;
      }
      return (
        entry.projectId === context.projectId &&
        entry.sessionId === context.sessionId
      );
    });
    if (!matches.length) return [];
    await this.bound(context);
    return matches.map(([, entry]) => entry.path);
  }

  /** Reissue only existing roots for available plugins in the bound conversation. */
  async restoreExisting(
    context: ToolContext,
    owners: readonly { id: string; lifetime: AbortSignal }[],
  ): Promise<void> {
    if (!context.projectId || !context.sessionId) return;
    for (const owner of owners) {
      if (owner.lifetime.aborted) continue;
      const key = JSON.stringify([
        owner.id,
        context.projectId,
        context.sessionId,
      ]);
      const current = this.issued.get(key);
      if (current && !current.lifetime.aborted) continue;
      try {
        await this.directory(owner.id, context, owner.lifetime, true);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  }
}
