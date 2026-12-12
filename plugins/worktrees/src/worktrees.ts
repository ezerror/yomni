import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, readdir, lstat } from "node:fs/promises";
import { basename, join } from "node:path";
import { performance } from "node:perf_hooks";
import { simpleGit } from "simple-git";
import lockfile from "proper-lockfile";
import writeFileAtomic from "write-file-atomic";
import type { ProjectWorktreeIdentities, WorktreeIdentity } from "@yomni/contracts/worktrees";
import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import { checkedWorktreeRoot, WorktreeRootUnavailable } from "./project-worktree-root";
import type { WorktreeProgress } from "../shared/worktree-progress";
import { matchesProgressInstance, registerProgressInstance } from "./progress-instance";
import { gitPathLine, resolveGitMetadataPath, resolveWorktreeHostPath, sameWorktreePath } from "./git-paths";

export type Mode = "full" | "deferred" | "sparse";
export interface CreateInput { name: string; ref: string; branch?: string; mode: Mode; directories?: string[]; workers?: number }
export interface Timing { totalMs: number; registerMs: number; checkoutMs: number }
export interface Managed {
  id: string; path: string; name: string; mode: Mode; state: "creating" | "pending" | "ready" | "error";
  base: string; createdAt: string; directories: string[]; workers: number; timing?: Timing;
}
export interface WorktreeEntry { path: string; head: string; branch?: string; detached: boolean; locked: boolean; prunable: boolean }
export interface ViewEntry extends WorktreeEntry { id: string; name: string; managed: boolean; primary: boolean; state: string; mode?: Mode; timing?: Timing; progress?: WorktreeProgress }
interface Repository { root: string; common: string; key: string; registry: string; directory: string }
interface Registry {
  version: 1;
  items: Managed[];
  progress?: Record<string, Record<string, WorktreeProgress>>;
  progressInstances?: Record<string, string>;
}
export class WorktreeError extends Error {}
const keyOf = (text: string) => createHash("sha256").update(process.platform === "win32" ? text.toLowerCase() : text).digest("hex").slice(0, 24);
const same = sameWorktreePath;
// Git refs can contain Unicode spaces, including at either end.
const trimRefInput = (text: string) => text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");
export function parseWorktrees(text: string): WorktreeEntry[] {
  return text.split("\0\0").filter(Boolean).map(record => {
    const entry: WorktreeEntry = { path: "", head: "", detached: false, locked: false, prunable: false };
    for (const field of record.split("\0")) {
      if (field.startsWith("worktree ")) entry.path = resolveWorktreeHostPath(field.slice(9));
      else if (field.startsWith("HEAD ")) entry.head = field.slice(5);
      else if (field.startsWith("branch ")) entry.branch = field.slice(7).replace(/^refs\/heads\//, "");
      else if (field === "detached") entry.detached = true;
      else if (field === "locked" || field.startsWith("locked ")) entry.locked = true;
      else if (field === "prunable" || field.startsWith("prunable ")) entry.prunable = true;
    }
    return entry;
  }).filter(entry => entry.path);
}
export function checkedInput(raw: unknown): CreateInput {
  const input = raw as CreateInput;
  if (!input || typeof input.name !== "string" || input.name.length > 80) throw new WorktreeError("请输入工作树名称，最多 80 字。");
  const name = worktreeDisplayName(input.name);
  if (!name) throw new WorktreeError("请输入工作树名称，最多 80 字。");
  const ref = typeof input.ref === "string" ? trimRefInput(input.ref) : "";
  if (!ref || input.ref.length > 250 || /[\x00-\x1f]/.test(input.ref)) throw new WorktreeError("请输入有效的起点分支、标签或提交。");
  if (!["full", "deferred", "sparse"].includes(input.mode)) throw new WorktreeError("请选择完整、延迟或稀疏检出。");
  const branch = typeof input.branch === "string" ? trimRefInput(input.branch) : "";
  if (input.branch !== undefined && (!branch || input.branch.length > 200 || branch.startsWith("-"))) throw new WorktreeError("请输入有效的新分支名称，或留空使用分离 HEAD。");
  const workers = input.workers ?? 1;
  if (![0, 1, 2, 4, 8].includes(workers)) throw new WorktreeError("检出进程数应为自动、1、2、4 或 8。");
  const directories = input.directories ?? [];
  if (!Array.isArray(directories) || directories.length > 50 || directories.some(value => typeof value !== "string" || !value.trim() || value.length > 250 || /[\x00-\x1f\\:*?"<>|]/.test(value) || value.startsWith("/") || value.startsWith("-") || value.split("/").some(part => part === ".." || part === "." || part === ".git" || !part))) throw new WorktreeError("稀疏目录请使用仓库内相对目录，每行一个，如 packages/core。");
  if (input.mode === "sparse" && !directories.length) throw new WorktreeError("请至少填写一个需要检出的目录。");
  return { name, ref, mode: input.mode, directories, workers, ...(branch ? { branch } : {}) };
}
function worktreeDisplayName(name: string) {
  return name
    .replace(/[\x00-\x1f\x7f-\x9f]/g, " ")
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, "")
    .normalize("NFC")
    .trim();
}
export function friendlyError(error: unknown): string {
  if (error instanceof WorktreeError || error instanceof WorktreeRootUnavailable) return error.message;
  const message = error instanceof Error ? error.message : String(error);
  if (/仍有对话使用/.test(message)) return "仍有对话使用此工作树，请在这些对话中切回项目工作区后再移除。";
  if (/待发送消息|当前任务.*结束/.test(message)) return "请等待当前任务结束并处理待发送消息后再切换工作区。";
  if (/先关闭.*终端/.test(message)) return "请先关闭此对话的终端，再切换工作区。";
  if (/工作树目录已失效|工作区绑定已改变/.test(message)) return "工作树目录已失效，请刷新列表并重新选择。";
  if (/abort|cancel/i.test(message)) return "操作已取消。请刷新列表检查工作树状态。";
  if (/already.*(exists|checked out)|already used by worktree/i.test(message)) return "分支已存在或已被其他工作树使用，请换一个分支名。";
  if (/not a git repository|cannot change to/i.test(message)) return "当前目录不是可用的 Git 仓库，请检查项目目录。";
  if (/not a valid|unknown revision|needed a single revision|invalid reference|bad revision/i.test(message)) return "找不到指定分支或提交，请检查起点引用。";
  if (/not.*clean|modified|untracked|overwritten|contains modified/i.test(message)) return "工作树有未保存改动或文件冲突，请先提交、备份或整理文件后重试。";
  if (/ENOENT.*git|git.*ENOENT/i.test(message)) return "未找到 Git，请安装 Git 并将它加入 PATH 后重试。";
  if (/lock|ELOCKED/i.test(message)) return "仓库正在被另一项操作使用，请稍后重试。";
  return "Git 操作未完成，请检查仓库、分支和文件占用后重试；详细原因已记录到后台。";
}

/** Native Git owns worktree layout, refs, filters and checkout. No copied object database. */
export class WorktreeManager {
  constructor(private storagePath: string, private worktreesPath: string) {}
  async git(cwd: string, args: string[], signal?: AbortSignal, workers = 1): Promise<string> {
    signal?.throwIfAborted();
    if (isRemotePath(cwd)) throw new WorktreeError("This worktree action requires a local Git project.");
    const git = simpleGit({ baseDir: cwd, maxConcurrentProcesses: 1, config: [`checkout.workers=${workers}`, "checkout.thresholdForParallelism=100"], ...(signal ? { abort: signal } : {}), timeout: { block: 120000 } });
    return git.raw(args);
  }
  private async repository(workspace: string, signal?: AbortSignal): Promise<Repository> {
    if (!workspace) throw new WorktreeError("请先打开本地 Git 项目。");
    const root = await realpath(resolveGitMetadataPath(workspace, gitPathLine(await this.git(workspace, ["rev-parse", "--show-toplevel"], signal))));
    const common = await realpath(resolveGitMetadataPath(root, gitPathLine(await this.git(root, ["rev-parse", "--git-common-dir"], signal))));
    const key = keyOf(common);
    const directory = join(this.storagePath, key);
    return { root, common, key, directory, registry: join(directory, "worktrees.json") };
  }
  async repositoryIdentity(workspace: string, signal: AbortSignal): Promise<string | undefined> {
    try {
      return (await this.repository(workspace, signal)).common;
    } catch (error) {
      signal.throwIfAborted();
      if (/not a git repository|cannot change to|ENOENT/i.test(String(error))) return undefined;
      throw error;
    }
  }
  private async read(repo: Repository): Promise<Registry> {
    try {
      const result = JSON.parse(await readFile(repo.registry, "utf8"));
      if (result.version !== 1 || !Array.isArray(result.items)) throw new Error("Invalid worktree registry");
      return result;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, items: [] };
      throw new WorktreeError("工作树记录无法读取，请先备份插件数据并检查文件；Git 中的工作树仍然保留。");
    }
  }
  private save(repo: Repository, registry: Registry) { return writeFileAtomic(repo.registry, JSON.stringify(registry, null, 2)); }
  private async locked<T>(workspace: string, signal: AbortSignal | undefined, action: (repo: Repository, registry: Registry) => Promise<T>): Promise<T> {
    const repo = await this.repository(workspace, signal);
    await mkdir(repo.directory, { recursive: true });
    const release = await lockfile.lock(repo.directory, { stale: 30000, retries: { retries: 30, minTimeout: 100, maxTimeout: 500 } });
    try { signal?.throwIfAborted(); return await action(repo, await this.read(repo)); }
    finally { await release(); }
  }
  private entries(repo: Repository, signal?: AbortSignal) { return this.git(repo.root, ["worktree", "list", "--porcelain", "-z"], signal).then(parseWorktrees); }
  async isRepository(workspace: string, signal?: AbortSignal): Promise<boolean> {
    try {
      return (await this.git(workspace, ["rev-parse", "--is-inside-work-tree"], signal)).trim() === "true";
    } catch (error) {
      if (/not a git repository/i.test(String(error))) return false;
      throw error;
    }
  }
  async currentBranch(workspace: string, signal?: AbortSignal): Promise<string> {
    const branch = (await this.git(workspace, ["branch", "--show-current"], signal)).replace(/\r?\n$/, "");
    return branch || (await this.git(workspace, ["rev-parse", "--short", "HEAD"], signal)).trim();
  }
  async listBranches(workspace: string, signal?: AbortSignal): Promise<{ branches: string[]; remoteBranches: string[] }> {
    const refs = await this.git(workspace, ["for-each-ref", "--format=%(refname:short)%09%(refname)", "refs/heads/", "refs/remotes/"], signal);
    const rows = refs.split(/\r?\n/).filter(Boolean);
    return { branches: rows.map(value => value.split("\t")[0]!), remoteBranches: rows.filter(value => value.includes("\trefs/remotes/")).map(value => value.split("\t")[0]!) };
  }
  private async views(repo: Repository, signal?: AbortSignal, projectId?: string): Promise<ViewEntry[]> {
    const [entries, registry] = await Promise.all([this.entries(repo, signal), this.read(repo)]);
    const views = await Promise.all(entries.map(async (entry, index): Promise<ViewEntry> => {
      const saved = registry.items.find(item => same(item.path, entry.path));
      const milestones = saved && registry.progress?.[saved.id];
      const progress = projectId && index !== 0 && saved?.state === "ready" &&
        !entry.locked && !entry.prunable &&
        (await matchesProgressInstance(
          repo.common,
          entry.path,
          registry.progressInstances?.[saved.id],
        ))
        ? milestones && Object.hasOwn(milestones, projectId)
          ? milestones[projectId]
          : { status: "todo" as const, note: "" }
        : undefined;
      const directoryName = basename(entry.path);
      const generated = index > 0 && /^[0-9a-f]{24}$/.test(directoryName);
      const fallbackName = generated ? entry.branch ?? basename(entries[0]!.path) : directoryName;
      return {
        ...entry,
        id: saved?.id ?? keyOf(entry.path),
        name: worktreeDisplayName(saved?.name ?? fallbackName),
        managed: Boolean(saved),
        primary: index === 0,
        state: saved?.state ?? "external",
        ...(saved ? { mode: saved.mode, ...(saved.timing ? { timing: saved.timing } : {}) } : {}),
        ...(progress ? { progress } : {}),
      };
    }));
    signal?.throwIfAborted();
    return views;
  }
  async list(workspace: string, signal?: AbortSignal, projectId?: string): Promise<{ entries: ViewEntry[]; branches: string[]; remoteBranches: string[] }> {
    const repo = await this.repository(workspace, signal);
    const [entries, refs] = await Promise.all([this.views(repo, signal, projectId), this.listBranches(repo.root, signal)]);
    return { entries, ...refs };
  }
  async identities(workspace: string, paths: readonly string[], signal: AbortSignal): Promise<ProjectWorktreeIdentities> {
    let repo: Repository;
    try {
      repo = await this.repository(workspace, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (/not a git repository|cannot change to|ENOENT/i.test(String(error))) return { bindings: [] };
      throw error;
    }
    const entries = (await this.views(repo, signal)).filter((entry) => !entry.prunable);
    const identify = (path: string): WorktreeIdentity | undefined => {
      const entry = entries.find((candidate) => same(candidate.path, path));
      if (!entry) return undefined;
      return {
        name: entry.name,
        primary: entry.primary,
        ...(entry.branch ? { branch: entry.branch } : {}),
        ...(entry.detached && entry.head ? { commit: entry.head.slice(0, 8) } : {}),
      };
    };
    const project = identify(repo.root);
    return {
      ...(project ? { project } : {}),
      bindings: paths.flatMap((path) => {
        const worktree = !isRemotePath(path) && identify(same(path, workspace) ? repo.root : path);
        return worktree ? [{ path, worktree }] : [];
      }),
    };
  }
  updateProgress(workspace: string, projectId: string, id: string, progress: WorktreeProgress, signal?: AbortSignal) {
    return this.locked(workspace, signal, async (repo, registry) => {
      const item = await this.managed(repo, registry, id, signal);
      if (item.state !== "ready")
        throw new WorktreeError("Choose an available managed worktree.");
      if (!(await matchesProgressInstance(repo.common, item.path, registry.progressInstances?.[id])))
        throw new WorktreeError(
          "Worktree progress identity could not be verified. Refresh the worktree list before updating progress.",
        );
      signal?.throwIfAborted();
      registry.progress ??= {};
      registry.progress[item.id] = { ...registry.progress[item.id], [projectId]: progress };
      await this.save(repo, registry);
      return progress;
    });
  }
  async create(workspace: string, raw: unknown, signal?: AbortSignal, report?: (update: { label: string; detail?: string }) => Promise<void>, selectRoot?: () => Promise<string | undefined>): Promise<Managed> {
    const input = checkedInput(raw);
    return this.locked(workspace, signal, async (repo, registry) => {
      const started = performance.now();
      let base: string;
      let unborn = false;
      try { base = (await this.git(repo.root, ["rev-parse", "--verify", "--end-of-options", `${input.ref}^{commit}`], signal)).trim(); }
      catch (error) {
        if (input.ref !== "HEAD") throw error;
        const branch = (await this.git(repo.root, ["symbolic-ref", "--quiet", "--short", "HEAD"], signal)).replace(/\r?\n$/, "");
        if (!branch) throw error;
        if (input.mode !== "full") throw new WorktreeError("仓库尚无首次提交，请使用完整创建，或先在项目中提交一次。");
        base = `unborn:${branch}`;
        unborn = true;
      }
      if (input.branch) await this.git(repo.root, ["check-ref-format", "--branch", input.branch], signal);
      const main = (await this.entries(repo, signal))[0]!;
      const id = randomUUID();
      const selected = await selectRoot?.();
      const parent = join(
        selected ? await checkedWorktreeRoot(selected) : this.worktreesPath,
        id,
      );
      await mkdir(parent, { recursive: !selected }).catch((error: unknown) => {
        if (selected) throw new WorktreeRootUnavailable();
        throw error;
      });
      const actualParent = await realpath(parent);
      if (selected && !same(parent, actualParent)) throw new WorktreeRootUnavailable();
      const target = join(actualParent, basename(main.path));
      const item: Managed = { id, path: target, name: input.name, base, mode: input.mode, state: "creating", directories: input.directories ?? [], workers: input.workers ?? 1, createdAt: new Date().toISOString() };
      registry.items.push(item);
      await this.save(repo, registry);
      try {
        await report?.({ label: "正在准备工作空间", detail: `Preparing worktree (${input.ref})` });
        const args = unborn
          ? ["worktree", "add", "--orphan", "-b", input.branch ?? `yomni/${id.slice(0, 8)}`, "--", target]
          : ["worktree", "add", "--no-checkout", ...(input.branch ? ["-b", input.branch] : ["--detach"]), "--", target, base];
        const registered = performance.now();
        await this.git(repo.root, args, signal, item.workers);
        const registerMs = performance.now() - registered;
        const progressInstance = await registerProgressInstance(repo.common, target).catch((error: unknown) => {
          console.warn("Could not register worktree progress identity", error);
          return undefined;
        });
        if (progressInstance) {
          registry.progressInstances ??= {};
          registry.progressInstances[id] = progressInstance;
        }
        item.state = "pending";
        await this.save(repo, registry);
        let checkoutMs = 0;
        if (input.mode !== "deferred" && !unborn) {
          await report?.({ label: "正在检出文件", detail: `Checking out files at ${base.slice(0, 8)}` });
          const checkoutStart = performance.now();
          await this.populate(item, signal);
          checkoutMs = performance.now() - checkoutStart;
        }
        if (unborn) item.state = "ready";
        item.timing = { registerMs, checkoutMs, totalMs: performance.now() - started };
        await this.save(repo, registry);
        await report?.({ label: "工作树已创建", detail: `Worktree created at ${target}` });
        return structuredClone(item);
      } catch (error) {
        // Preserve registered partial worktrees and branches; never roll back user files with force.
        item.state = "error";
        await this.save(repo, registry);
        throw error;
      }
    });
  }
  private async populate(item: Managed, signal?: AbortSignal) {
    if ((await readdir(item.path)).some(name => name !== ".git")) throw new WorktreeError("延迟工作树中已有文件，无法直接检出。请先备份或移走这些文件。");
    if (item.mode === "sparse") await this.git(item.path, ["sparse-checkout", "set", "--cone", "--", ...item.directories], signal, item.workers);
    await this.git(item.path, ["reset", "--hard", "HEAD"], signal, item.workers);
    item.state = "ready";
  }
  private async managed(repo: Repository, registry: Registry, id: string, signal?: AbortSignal): Promise<Managed> {
    const item = registry.items.find(item => item.id === id);
    const entries = await this.entries(repo, signal);
    if (!item || !entries.some(entry => same(entry.path, item.path)) || same(entries[0]!.path, item.path)) throw new WorktreeError("只能操作此插件创建且仍登记在仓库中的工作树，请刷新列表。");
    const entry = entries.find(entry => same(entry.path, item.path))!;
    if (entry.locked || entry.prunable) throw new WorktreeError("工作树已锁定或目录不可用，请先在 Git 中检查状态。");
    if ((await lstat(item.path)).isSymbolicLink()) throw new WorktreeError("工作树目录已被替换，请检查实际目录后重试。");
    const actual = await this.repository(item.path, signal);
    if (!same(actual.common, repo.common) || !same(actual.root, item.path)) throw new WorktreeError("工作树与仓库记录不一致，请重新检查。");
    return item;
  }
  materialize(workspace: string, id: string, signal?: AbortSignal) {
    return this.locked(workspace, signal, async (repo, registry) => {
      const item = await this.managed(repo, registry, id, signal);
      if (item.state !== "pending") throw new WorktreeError("当前工作树无需初始检出，请刷新状态。");
      const start = performance.now();
      try { await this.populate(item, signal); }
      catch (error) { item.state = "error"; await this.save(repo, registry); throw error; }
      item.timing = { registerMs: item.timing?.registerMs ?? 0, checkoutMs: performance.now() - start, totalMs: (item.timing?.totalMs ?? 0) + performance.now() - start };
      await this.save(repo, registry);
      return structuredClone(item);
    });
  }
  checkout(workspace: string, id: string, ref: string, detached: boolean, signal?: AbortSignal) {
    return this.locked(workspace, signal, async (repo, registry) => {
      const item = await this.managed(repo, registry, id, signal);
      if (item.state !== "ready") throw new WorktreeError("请先完成初始检出，再切换分支。");
      if (typeof ref !== "string" || !ref || ref.startsWith("-") || ref.length > 250 || /[\x00-\x1f]/.test(ref)) throw new WorktreeError("请输入有效分支或提交。");
      if ((await this.git(item.path, ["status", "--porcelain", "-z", "--untracked-files=normal"], signal)).length) throw new WorktreeError("工作树中有未提交或未跟踪文件，请先提交、备份或整理后切换。");
      const start = performance.now();
      if (detached) {
        const oid = (await this.git(item.path, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], signal)).trim();
        await this.git(item.path, ["checkout", "--detach", "--no-overwrite-ignore", oid, "--"], signal, item.workers);
      } else {
        await this.git(item.path, ["show-ref", "--verify", `refs/heads/${ref}`], signal);
        await this.git(item.path, ["checkout", "--no-overwrite-ignore", ref, "--"], signal, item.workers);
      }
      return { checkoutMs: performance.now() - start };
    });
  }
  remove(workspace: string, id: string, signal?: AbortSignal) {
    return this.locked(workspace, signal, async (repo, registry) => {
      const item = await this.managed(repo, registry, id, signal);
      let emptyUninitialized = false;
      if (item.state === "pending" || item.state === "error") {
        if ((await readdir(item.path)).some(name => name !== ".git")) throw new WorktreeError("未完成的工作树中已有文件，请先备份并手动整理后重试。");
        const indexPath = gitPathLine(await this.git(item.path, ["rev-parse", "--git-path", "index"], signal));
        try { await lstat(resolveGitMetadataPath(item.path, indexPath)); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; emptyUninitialized = true; }
      } else if ((await this.git(item.path, ["status", "--porcelain", "-z", "--untracked-files=normal", "--ignored=matching"], signal)).length) {
        throw new WorktreeError("工作树中有改动、未跟踪或忽略文件，请先备份或整理，再移除。");
      }
      const instance = registry.progressInstances?.[id];
      if (instance && !(await matchesProgressInstance(repo.common, item.path, instance))) {
        throw new WorktreeError("工作树已被替换，请在 Git 中检查并管理当前检出。");
      }
      // Git treats --no-checkout trees as dirty. Force is limited to an empty, index-less tree.
      await this.git(repo.root, ["worktree", "remove", ...(emptyUninitialized ? ["--force"] : []), "--", item.path], signal);
      registry.items = registry.items.filter(saved => saved.id !== id);
      if (registry.progress) delete registry.progress[id];
      if (registry.progressInstances) delete registry.progressInstances[id];
      await this.save(repo, registry);
      return { removed: true, branchRetained: true };
    });
  }
}
