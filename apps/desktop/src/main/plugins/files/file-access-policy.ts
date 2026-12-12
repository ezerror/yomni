import type { PluginCommandExecution } from "@yomni/contracts";
import * as fs from "@yomni/plugin-sdk/workspace-fs";
import {
  basename,
  dirname,
  isAbsolute,
  isRemotePath,
  join,
  relative,
  resolve,
} from "@yomni/plugin-sdk/workspace-path";
import type { FileGrantStore } from "./file-grant-store";
const within = (root: string, path: string) => {
  if (isRemotePath(root) !== isRemotePath(path)) return false;
  try {
    const rel = relative(root, path);
    return (
      !rel ||
      (!isAbsolute(rel) &&
        rel !== ".." &&
        !rel.startsWith("../") &&
        !rel.startsWith("..\\"))
    );
  } catch {
    return false;
  }
};

/** Resolve actual targets and intersect the authorities of a file call chain. */
export class FileAccessPolicy {
  constructor(
    private readonly grants: FileGrantStore,
    private readonly additionalRoots?: (
      context: PluginCommandExecution["context"],
    ) => Promise<readonly string[]>,
    private readonly conversationRoots?: (context: PluginCommandExecution["context"], callers: readonly string[]) => Promise<readonly string[]>,
  ) {}
  async authorize(
    path: string,
    write: boolean,
    execution: PluginCommandExecution,
    follow = true,
    allowMissing = false,
  ): Promise<string> {
    const context = execution.context;
    let target =
      isAbsolute(path) || isRemotePath(path)
        ? path
        : context.workspacePath
          ? resolve(context.workspacePath, path)
          : undefined;
    if (!target)
      throw new Error("Relative file path requires a bound directory");
    // New files are checked against their real parent. Existing symlinks are resolved.
    try {
      target = follow
        ? await fs.realpath(target)
        : join(await fs.realpath(dirname(target)), basename(target));
    } catch (error) {
      if (
        (!write && !allowMissing) ||
        (error as NodeJS.ErrnoException).code !== "ENOENT"
      )
        throw error;
      const missing: string[] = [basename(target)];
      let ancestor = dirname(target);
      while (true) {
        try {
          target = join(await fs.realpath(ancestor), ...missing.reverse());
          break;
        } catch (cause) {
          if (
            !allowMissing ||
            (cause as NodeJS.ErrnoException).code !== "ENOENT" ||
            dirname(ancestor) === ancestor
          )
            throw cause;
          missing.push(basename(ancestor));
          ancestor = dirname(ancestor);
        }
      }
    }
    const extraRoots = (await this.additionalRoots?.(context)) ?? [];
    const extra = extraRoots.some((root) => within(root, target));
    const defaultRoot =
      !extra &&
      context.workspacePath &&
      isRemotePath(context.workspacePath) === isRemotePath(target)
        ? await fs.realpath(context.workspacePath)
        : undefined;
    let reference: string | undefined;
    if (!write && execution.originRequest?.resource) {
      try {
        const raw = JSON.parse(execution.originRequest.resource).path;
        if (typeof raw === "string") {
          let path = raw;
          if (path.startsWith("file://"))
            path = decodeURIComponent(new URL(path).pathname).replace(
              /^\/([a-zA-Z]:\/)/,
              "$1",
            );
          const candidate =
            isAbsolute(path) || isRemotePath(path)
              ? path
              : defaultRoot
                ? resolve(defaultRoot, path)
                : path;
          reference = await fs.realpath(candidate).catch(async (error) => {
            if (
              !allowMissing ||
              (error as NodeJS.ErrnoException).code !== "ENOENT"
            )
              throw error;
            return join(
              await fs.realpath(dirname(candidate)),
              basename(candidate),
            );
          });
        }
      } catch {
        /* A malformed resource never grants access. */
      }
    }
    for (const owner of [...new Set(execution.callers ?? [])]) {
      const granted =
        extra ||
        !!(defaultRoot && within(defaultRoot, target)) ||
        this.grants
          .list(owner, context.projectId ?? "")
          .some((g) => (!write || g.write) && within(g.path, target)) ||
        (!write && !!reference && within(reference, target));
      if (!granted) {
        const linked = await this.conversationRoots?.(context,execution.callers ?? []);
        context.signal.throwIfAborted();
        if (linked?.some(root=>within(root,target))) return target;
        throw new Error(
          `PermissionDenied: ${write ? "yomni.fs.write" : "yomni.fs.read"}: ${target}`,
        );
      }
    }
    if (!execution.callers?.length)
      throw new Error("File command requires a host-bound caller");
    context.signal.throwIfAborted();
    return target;
  }
}
