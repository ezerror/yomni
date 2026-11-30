import { constants } from "node:fs";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rmdir,
  stat,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, isAbsolute, join, relative } from "node:path";
import writeFileAtomic from "write-file-atomic";
import type { Project } from "@yomni/contracts";
import type { ServiceHandle } from "@yomni/contracts/plugin";
import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";

export class WorktreeRootUnavailable extends Error {
  constructor() {
    super(
      "Choose another writable worktree directory in Project Settings or restore the default.",
    );
  }
}

export async function checkedWorktreeRoot(
  path: string,
  useCanonical: boolean = false,
): Promise<string> {
  try {
    if (!isAbsolute(path) || isRemotePath(path)) throw new Error();
    const canonical = await realpath(path);
    if (
      (!useCanonical && relative(path, canonical) !== "") ||
      canonical.split(/[\\/]/).some((part) => part.toLowerCase() === ".git") ||
      !(await stat(canonical)).isDirectory()
    )
      throw new Error();
    await access(canonical, constants.W_OK | constants.X_OK);
    return canonical;
  } catch {
    throw new WorktreeRootUnavailable();
  }
}

type RepositoryIdentity = (
  path: string,
  signal: AbortSignal,
) => Promise<string | undefined>;

/** One plugin-owned preference per project, shared by interactive and task allocation. */
export class ProjectWorktreeRoots {
  constructor(
    private readonly storagePath: string,
    private readonly projects: () => ServiceHandle | undefined,
    private readonly identity: RepositoryIdentity,
  ) {}

  private file(projectId: string) {
    const key = createHash("sha256").update(projectId).digest("hex");
    return join(this.storagePath, "project-worktree-roots", key + ".json");
  }

  private async project(id: string, signal: AbortSignal) {
    const project = (await this.projects()?.call(
      "get",
      { id },
      { projectId: id, signal },
    )) as Project | undefined;
    return project?.id === id && project.source === "local"
      ? project
      : undefined;
  }

  private async read(id: string): Promise<string | null> {
    const value: unknown = await readFile(this.file(id), "utf8")
      .then((text) => JSON.parse(text))
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
    if (value === null || typeof value === "string") return value;
    throw new WorktreeRootUnavailable();
  }

  async setting(projectId: string, signal: AbortSignal) {
    if (!(await this.project(projectId, signal)))
      throw new WorktreeRootUnavailable();
    return this.read(projectId);
  }

  async update(projectId: string, path: string | null, signal: AbortSignal) {
    if (!(await this.project(projectId, signal)))
      throw new WorktreeRootUnavailable();
    const root = path === null ? null : await checkedWorktreeRoot(path, true);
    if (root !== null) {
      try {
        // The host's access check does not validate Windows directory ACLs.
        const probe = await mkdtemp(join(root, ".yomni-worktree-check-"));
        await rmdir(probe);
      } catch {
        throw new WorktreeRootUnavailable();
      }
    }
    const file = this.file(projectId);
    await mkdir(dirname(file), { recursive: true });
    signal.throwIfAborted();
    await writeFileAtomic(file, JSON.stringify(root));
    return root;
  }

  async forWorkspace(
    projectId: string | undefined,
    workspace: string,
    signal: AbortSignal,
  ) {
    if (!projectId || isRemotePath(workspace)) return undefined;
    const root = await this.read(projectId);
    if (root === null) return undefined;
    const project = await this.project(projectId, signal);
    if (!project) return undefined;
    const common = await this.identity(project.path, signal);
    const source = await this.identity(workspace, signal);
    return common && source && relative(common, source) === ""
      ? root
      : undefined;
  }
}
