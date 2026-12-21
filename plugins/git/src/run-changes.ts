import { createHash, randomUUID } from "node:crypto";
import {
  lstat,
  readlink,
  readFile as workspaceReadFile,
} from "./adapters/host";
import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "@yomni/plugin-sdk/workspace-path";
import { applyPatch, createTwoFilesPatch, diffLines } from "diff";
import type {
  RunChangedFile,
  RunChangesContext,
  RunChangesSummary,
  ToolContext,
} from "@yomni/plugin-sdk/agent";
import type { ServiceHandle } from "@yomni/plugin-sdk";
import { git, gitBlobs, gitBytes, repository, selectedPaths } from "./git-backend";
import { parseGitChangeList } from "./git-change-list";
import { turnReflogCursor, turnRevisionBases } from "./turn-revisions";
import { workspaceChangePath } from "./workspace-change-path";
import {
  reviewOptions,
  type ReviewScope,
  type GitReviewOptions,
} from "./review-scopes";

const FILE_LIMIT = 1024 * 1024;
const contentLimit = (path: string) =>
  /\.(png|jpe?g|webp|gif)$/i.test(path) ? 8 * 1024 * 1024 : FILE_LIMIT;
const TOTAL_LIMIT = 32 * 1024 * 1024;
const TURN_PATH_LIMIT = 120;
const TURN_CONTENT_LIMIT = 8 * 1024 * 1024;
const digest = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");
type OverviewBlobs = Promise<Awaited<ReturnType<typeof gitBlobs>> | undefined>;
const isCommit = (head: string) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head);
type Content = {
  hash: string;
  text?: string;
  unavailable?: string;
  image?: string;
};
export type ChangedFile = RunChangedFile & {
  repositoryId?: string;
  repositoryPath?: string;
  oldPath?: string;
  pathChange?: "renamed" | "copied";
  before?: string;
  after?: string;
  beforeImage?: string;
  afterImage?: string;
};
export interface ChangeReview {
  baseHead?: string;
  targetRef?: string;
  projectId?: string | undefined;
  sessionId: string;
  runId: string;
  recordedAt?: number;
  files: ChangedFile[];
  added: number;
  removed: number;
  pending?: {
    toolCallId: string;
    path: string;
    added: number;
    removed: number;
  }[];
  incomplete?: boolean;
}
export type ReviewTurn = {
  repositories?: Record<string,number>;
  runId: string;
  projectId: string | undefined;
  recordedAt: number;
  files: number;
};
function content(buffer: Buffer): Content {
  const hash = digest(buffer);
  const mime = buffer
    .subarray(0, 8)
    .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    ? "image/png"
    : buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255
      ? "image/jpeg"
      : buffer.toString("ascii", 0, 4) === "RIFF" &&
          buffer.toString("ascii", 8, 12) === "WEBP"
        ? "image/webp"
        : /^GIF8[79]a$/.test(buffer.toString("ascii", 0, 6))
          ? "image/gif"
          : undefined;
  if (mime)
    return {
      hash,
      unavailable: "binary",
      image: `data:${mime};base64,${buffer.toString("base64")}`,
    };
  if (buffer.includes(0)) return { hash, unavailable: "binary" };
  try {
    return {
      hash,
      text: new TextDecoder("utf-8", { fatal: true }).decode(buffer),
    };
  } catch {
    return { hash, unavailable: "encoding" };
  }
}
async function workingFile(
  root: string,
  path: string,
): Promise<Content | null> {
  // Git filenames are data, but still reject traversal before filesystem access.
  selectedPaths([path], true);
  const target = join(root, path);
  const stat = await lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  });
  if (!stat) return null;
  if (stat.isSymbolicLink())
    return { hash: digest(await readlink(target)), unavailable: "symlink" };
  if (!stat.isFile())
    return { hash: String(stat.mtimeMs), unavailable: "directory" };
  if (stat.size > contentLimit(path))
    return { hash: `${stat.size}:${stat.mtimeMs}`, unavailable: "large" };
  return content(await workspaceReadFile(target));
}
async function headFile(
  root: string,
  head: string | undefined,
  path: string,
  signal: AbortSignal,
  knownExists = false,
): Promise<Content | null> {
  if (!head) return null;
  if (head === "INDEX") {
    const entries = await git(
      root,
      ["ls-files", "--stage", "-z", "--", path],
      signal,
    );
    const item = entries
      .split("\0")
      .find((line) => line.split("\t")[0]?.endsWith(" 0"));
    if (!item) return null;
    const id = item.split("\t")[0]!.split(" ")[1]!;
    if (
      Number((await git(root, ["cat-file", "-s", id], signal)).trim()) >
      contentLimit(path)
    )
      return { hash: id, unavailable: "large" };
    return content(await gitBytes(root, ["cat-file", "blob", id], signal));
  }
  if (knownExists) {
    const object = `${head}:${path}`;
    const size = Number(
      (await git(root, ["cat-file", "-s", object], signal)).trim(),
    );
    if (size > contentLimit(path))
      return { hash: object, unavailable: "large" };
    return content(await gitBytes(root, ["cat-file", "blob", object], signal));
  }
  const object = await git(root, ["ls-tree", "-z", head, "--", path], signal);
  if (!object) return null;
  const id = object.split("\t")[0]!.split(" ").at(-1)!;
  const size = Number((await git(root, ["cat-file", "-s", id], signal)).trim());
  if (size > contentLimit(path)) return { hash: id, unavailable: "large" };
  return content(await gitBytes(root, ["cat-file", "blob", id], signal));
}
async function headOf(root: string, signal: AbortSignal) {
  return git(root, ["rev-parse", "--verify", "HEAD"], signal).then(
    (value) => value.trim(),
    () => undefined,
  );
}
function reviewLineCounts(
  left: string,
  right: string,
  worktree?: Pick<ChangedFile, "added" | "removed">,
) {
  const count = (stripTrailingCr: boolean, timeout: number) => {
    const diff = diffLines(left, right, { stripTrailingCr, timeout, maxEditLength: 20_000 });
    if (!diff) return;
    let added = 0, removed = 0;
    for (const part of diff) {
      if (part.added) added += part.count;
      if (part.removed) removed += part.count;
    }
    return { added, removed };
  };
  // Git may check out LF blobs as CRLF. Verify that Git's own --numstat
  // agrees before disregarding line endings. Keep both original texts for
  // patching, and preserve literal comparisons for turns, refs and the index.
  if (worktree && left.includes("\r\n") !== right.includes("\r\n")) {
    const start = Date.now();
    const normalized = count(true, 150);
    if (
      !normalized ||
      (normalized.added === worktree.added && normalized.removed === worktree.removed)
    ) return normalized;
    return count(false, Math.max(0, 150 - (Date.now() - start)));
  }
  return count(false, 150);
}
function changed(
  path: string,
  before: Content | null,
  after: Content | null,
  includeUnchanged = false,
  worktree?: Pick<ChangedFile, "added" | "removed">,
): ChangedFile | undefined {
  if ((!before && !after) || (!includeUnchanged && before?.hash === after?.hash))
    return undefined;
  const status = !before ? "added" : !after ? "deleted" : "modified";
  const unavailable = before?.unavailable ?? after?.unavailable;
  const left = before?.text ?? "",
    right = after?.text ?? "";
  const counts = unavailable ? undefined : reviewLineCounts(left, right, worktree);
  return {
    path,
    status,
    added: counts?.added ?? 0,
    removed: counts?.removed ?? 0,
    ...(unavailable || !counts ? { unavailable: unavailable ?? "complex" } : {}),
    ...(!unavailable ? { before: left, after: right } : {}),
    ...(before?.image ? { beforeImage: before.image } : {}),
    ...(after?.image ? { afterImage: after.image } : {}),
  };
}

type WorkspaceSnapshot = {
  repositoryId?: string;
  root: string;
  head: string | undefined;
  reflog: string;
  paths: Set<string>;
  files: Map<string, Content | null>;
  overlapping: boolean;
};

async function dirtyPaths(root: string, signal: AbortSignal) {
  const output = await git(
    root,
    [
      "-c", "core.fsmonitor=false", "status", "--porcelain=v1",
      "-z", "--no-renames", "--untracked-files=all",
    ],
    signal,
  );
  return new Set(output.split("\0").filter(Boolean).map((entry) => entry.slice(3)));
}

function contentBytes(value: Content | null) {
  return Buffer.byteLength(value?.text ?? "") + (value?.image?.length ?? 0);
}

/** Collect explicit file writer events and compare the Git workspace across a turn. */
export class WorkspaceChangeReview {
  constructor(private readonly storage: string) {}
  private readonly active = new Map<string, ChangeReview>();
  private readonly deleted = new Set<string>();
  private readonly writes = new Map<string, Promise<void>>();
  private readonly snapshots = new Map<string, Set<WorkspaceSnapshot>>();
  private readonly histories = new Map<string, Promise<ReviewTurn[]>>();

  async captureWorkspace(context: RunChangesContext, selected?: {id:string;path:string}) {
    const root = selected?.path ?? await repository(context).catch(() => undefined);
    if (!root) return;
    const snapshot: WorkspaceSnapshot = {
      root,
      ...(selected ? {repositoryId:selected.id} : {}),
      head: undefined,
      reflog: "",
      paths: new Set(),
      files: new Map(),
      overlapping: false,
    };
    const captures = this.snapshots.get(root) ?? new Set<WorkspaceSnapshot>();
    for (const other of captures) {
      other.overlapping = true;
      snapshot.overlapping = true;
    }
    captures.add(snapshot);
    this.snapshots.set(root, captures);
    try {
      [snapshot.head, snapshot.paths, snapshot.reflog] = await Promise.all([
        headOf(root, context.signal),
        dirtyPaths(root, context.signal),
        turnReflogCursor(root, context.signal).catch(() => ""),
      ]);
      let bytes = 0;
      for (const path of [...snapshot.paths].slice(0, TURN_PATH_LIMIT)) {
        context.signal.throwIfAborted();
        const before = await workingFile(root, path).catch(() => undefined);
        if (before === undefined) continue;
        bytes += contentBytes(before);
        if (bytes > TURN_CONTENT_LIMIT) break;
        snapshot.files.set(path, before);
      }
      return snapshot;
    } catch {
      this.releaseWorkspace(snapshot);
    }
  }

  releaseWorkspace(snapshot: WorkspaceSnapshot | undefined) {
    if (!snapshot) return;
    const captures = this.snapshots.get(snapshot.root);
    captures?.delete(snapshot);
    if (captures?.size === 0) this.snapshots.delete(snapshot.root);
  }

  private async compareWorkspace(
    snapshot: WorkspaceSnapshot,
    signal: AbortSignal,
    existing: ChangedFile[],
  ) {
    if (snapshot.overlapping) return;
    const { root, head } = snapshot;
    const [target, dirty] = await Promise.all([
      headOf(root, signal),
      dirtyPaths(root, signal),
    ]);
    const bases = head && target && head !== target && snapshot.reflog
      ? await turnRevisionBases(root, head, target, snapshot.reflog, signal).catch(() => undefined)
      : undefined;
    const revisionPaths = bases ? [...bases.keys()] : target === head ? [] : (
      await git(
        root,
        head && target
          ? ["diff", "--no-renames", "--name-only", "-z", head, target, "--"]
          : ["ls-tree", "--name-only", "-r", "-z", (target ?? head)!],
        signal,
      )
    ).split("\0").filter(Boolean);
    const paths = new Set([...dirty, ...revisionPaths, ...snapshot.paths]);
    const files = new Map(existing.map((file) => [file.path, file]));
    let incomplete = paths.size > TURN_PATH_LIMIT || Boolean(head && target && head !== target && !bases);
    let bytes = 0;
    for (const path of [...paths].slice(0, TURN_PATH_LIMIT)) {
      signal.throwIfAborted();
      try {
        selectedPaths([path], true);
        const before = snapshot.paths.has(path)
          ? snapshot.files.get(path)
          : await headFile(root, bases ? bases.get(path) ?? target : head, path, signal);
        if (before === undefined) {
          incomplete = true;
          continue;
        }
        const after = await workingFile(root, path);
        bytes += contentBytes(before) + contentBytes(after);
        if (bytes > TURN_CONTENT_LIMIT) {
          incomplete = true;
          break;
        }
        const file = changed(path, before, after);
        if (file) files.set(path, file);
        else files.delete(path);
      } catch (error) {
        if (!signal.aborted) console.warn("Could not compare a turn file", error);
        incomplete = true;
      }
    }
    if (snapshot.overlapping) return;
    return { files: [...files.values()], incomplete };
  }
  async deleteSession(sessionId: string, signal: AbortSignal): Promise<void> {
    this.deleted.add(sessionId);
    this.active.delete(sessionId);
    this.histories.delete(sessionId);
    await this.writes.get(sessionId)?.catch(() => {});
    signal.throwIfAborted();
    const directory = dirname(this.path(sessionId, ""));
    let entries: string[];
    try {
      entries = await readdir(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    for (const name of entries) {
      signal.throwIfAborted();
      await rm(join(directory, name), { force: true });
    }
    await rmdir(directory);
  }
  private async save(review: ChangeReview): Promise<void> {
    const { sessionId, runId } = review;
    const writing = (this.writes.get(sessionId) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        if (this.deleted.has(sessionId)) return;
        const target = this.path(sessionId, runId);
        await mkdir(dirname(target), { recursive: true });
        const temporary = `${target}.${randomUUID()}.tmp`;
        review.recordedAt ??= Date.now();
        await writeFile(temporary, JSON.stringify(review));
        await rename(temporary, target);
        await writeFile(
          join(dirname(target), "latest.json"),
          JSON.stringify({ runId }),
        );
        this.histories.delete(sessionId);
      });
    this.writes.set(sessionId, writing);
    try {
      await writing;
    } finally {
      if (this.writes.get(sessionId) === writing) this.writes.delete(sessionId);
    }
  }
  activeReview(sessionId: string): ChangeReview | undefined {
    return this.active.get(sessionId);
  }
  private path(session: string, run: string) {
    return join(
      this.storage,
      "turn-changes",
      digest(session),
      digest(run) + ".json",
    );
  }
  beginEvents(
    context: RunChangesContext,
    service: ServiceHandle | undefined,
    changedUi: () => void,
    capture?: WorkspaceSnapshot | WorkspaceSnapshot[],
  ) {
    const snapshots = Array.isArray(capture) ? capture : capture ? [capture] : [];
    const folders = [...snapshots].sort((a,b)=>b.root.length-a.root.length);
    const locate = (value:string) => {
      if (!context.workspacePath) return;
      const absolute = value.startsWith("file://") ? value : resolve(context.workspacePath,value);
      const owner = folders.find(folder=>workspaceChangePath(absolute,folder.root));
      const repositoryPath = owner && workspaceChangePath(absolute,owner.root);
      const path = workspaceChangePath(absolute,context.workspacePath) ??
        (owner && repositoryPath ? join(owner.root,repositoryPath).replaceAll("\\","/") : undefined);
      return path ? {path, ...(owner?.repositoryId && repositoryPath ? {repositoryId:owner.repositoryId,repositoryPath} : {})} : undefined;
    };
    if (this.deleted.has(context.sessionId))
      throw new Error("This conversation was deleted.");
    const review: ChangeReview = {
      projectId: context.projectId,
      sessionId: context.sessionId,
      runId: context.runId,
      files: [],
      added: 0,
      removed: 0,
    };
    const originals = new Map<string, string | null>();
    const pending = new Map<
      string,
      { toolCallId: string; path: string; added: number; removed: number }
    >();
    const virtualAfter = new Map<string, string>();
    const sizes = new Map<string, number>();
    let storedBytes = 0;
    const stream = service?.subscribe("applied", {
      projectId: context.projectId,
      sessionId: context.sessionId,
      signal: context.lifetimeSignal ?? context.signal,
    });
    this.active.set(context.sessionId, review);
    let barrier: { token: string; done: () => void } | undefined;
    let incomplete = false;
    let closing = false;
    if (stream) void (async () => {
      try {
        for await (const raw of stream) {
          let event = raw as
            | { type: "barrier"; runId: string; token: string }
            | {
                type: "preview" | "preview-clear";
                runId: string;
                toolCallId: string;
                path?: string;
                added?: number;
                removed?: number;
              }
            | {
                type: "change";
                runId: string;
                toolCallId?: string;
                path: string;
                before: string | null;
                after: string;
              };
          if (event.runId !== context.runId) continue;
          if (event.type === "barrier") {
            if (event.token === barrier?.token) barrier.done();
            continue;
          }
          if ("path" in event && event.path) {
            const location = locate(event.path);
            if (!location) {
              if (event.toolCallId && pending.delete(event.toolCallId)) {
                review.pending = [...pending.values()];
                changedUi();
              }
              continue;
            }
            event = { ...event, path: location.path };
          }
          if (event.type === "preview" || event.type === "preview-clear") {
            if (event.type === "preview" && event.path) {
              const added = event.added ?? 0;
              const removed = event.removed ?? 0;
              const previous = pending.get(event.toolCallId);
              if (
                previous?.path === event.path &&
                previous.added === added &&
                previous.removed === removed
              )
                continue;
              pending.set(event.toolCallId, {
                toolCallId: event.toolCallId,
                path: event.path,
                added,
                removed,
              });
            } else if (!pending.delete(event.toolCallId)) continue;
            review.pending = [...pending.values()];
            changedUi();
            continue;
          }
          if (event.type !== "change") continue;
          if (event.toolCallId) pending.delete(event.toolCallId);
          review.pending = [...pending.values()];
          if (!originals.has(event.path) && originals.size >= 2000) {
            incomplete = true;
            continue;
          }
          const previous = virtualAfter.get(event.path);
          let after = event.after;
          if (previous !== undefined && previous !== event.before) {
            const patch = createTwoFilesPatch(
              event.path,
              event.path,
              event.before ?? "",
              event.after,
            );
            const merged = applyPatch(previous, patch);
            if (merged === false) {
              incomplete = true;
              continue;
            }
            after = merged;
          }
          const before = originals.has(event.path)
            ? (originals.get(event.path) ?? null)
            : event.before;
          const nextBytes =
            Buffer.byteLength(before ?? "") + Buffer.byteLength(after);
          if (
            storedBytes - (sizes.get(event.path) ?? 0) + nextBytes >
            TOTAL_LIMIT
          ) {
            incomplete = true;
            continue;
          }
          storedBytes += nextBytes - (sizes.get(event.path) ?? 0);
          sizes.set(event.path, nextBytes);
          if (!originals.has(event.path)) originals.set(event.path, before);
          virtualAfter.set(event.path, after);
          const file = changed(
            event.path,
            before === null ? null : content(Buffer.from(before)),
            content(Buffer.from(after)),
          );
          review.files = review.files.filter(
            (item) => item.path !== event.path,
          );
          if (file) review.files.push({...file, ...locate(event.path)});
          review.added = review.files.reduce(
            (sum, item) => sum + item.added,
            0,
          );
          review.removed = review.files.reduce(
            (sum, item) => sum + item.removed,
            0,
          );
          changedUi();
        }
      } catch (error) {
        if (closing) return;
        if (!(context.lifetimeSignal ?? context.signal).aborted)
          console.warn("Turn file change events interrupted", error);
        incomplete = true;
      }
    })();
    return {
      finish: async (signal: AbortSignal) => {
        pending.clear();
        review.pending = [];
        changedUi();
        if (
          service &&
          !signal.aborted &&
          !(context.lifetimeSignal ?? context.signal).aborted
        ) {
          const token = randomUUID();
          const arrival = new Promise<void>((resolve) => {
            barrier = { token, done: resolve };
          });
          try {
            await service.call(
              "barrier",
              { runId: context.runId, token },
              {
                projectId: context.projectId,
                sessionId: context.sessionId,
                signal,
              },
            );
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
              await Promise.race([
                arrival,
                new Promise<void>((_, reject) => {
                  timer = setTimeout(
                    () => reject(new Error("Change event barrier timed out")),
                    10_000,
                  );
                }),
              ]);
            } finally {
              clearTimeout(timer);
            }
          } catch (error) {
            if (!signal.aborted) console.warn("Could not drain turn file changes", error);
            incomplete = true;
          }
        } else if (service) incomplete = true;
        closing = true;
        try {
          await stream?.return?.();
        } catch (error) {
          if (!signal.aborted) console.warn("Could not close turn file change stream", error);
          incomplete = true;
        }
        for (const snapshot of snapshots) {
          if (signal.aborted) break;
          try {
            const own = review.files.filter(file=>locate(file.path)?.repositoryId === snapshot.repositoryId);
            const result = await this.compareWorkspace(
              snapshot,
              signal,
              own.map(file=>({...file,path:file.repositoryPath ?? file.path})),
            );
            if (result) {
              const incoming = result.files.flatMap(file=>{
                const location=locate(join(snapshot.root,file.path));
                return location?.repositoryId===snapshot.repositoryId && location ? [{...file,...location}] : [];
              });
              review.files = [...review.files.filter(file=>!own.includes(file)),...incoming];
              review.added = review.files.reduce(
                (sum, file) => sum + file.added, 0,
              );
              review.removed = review.files.reduce(
                (sum, file) => sum + file.removed, 0,
              );
              incomplete ||= result.incomplete;
            }
          } catch (error) {
            if (!signal.aborted) console.warn("Could not compare turn workspace", error);
            incomplete = true;
          }
        }
        for (const snapshot of snapshots) this.releaseWorkspace(snapshot);
        if (this.active.get(context.sessionId) === review)
          this.active.delete(context.sessionId);
        changedUi();
        if (!review.files.length || this.deleted.has(context.sessionId))
          return undefined;
        if (incomplete) review.incomplete = true;
        await this.save(review);
        if (this.deleted.has(context.sessionId)) return undefined;
        return this.summary(review);
      },
      dispose: () => {
        closing = true;
        for (const snapshot of snapshots) this.releaseWorkspace(snapshot);
        void stream?.return?.();
        if (this.active.get(context.sessionId) === review)
          this.active.delete(context.sessionId);
      },
    };
  }
  summary(review: ChangeReview): Omit<RunChangesSummary, "owner" | "runId"> {
    return {
      panelId: "yomni.git.panel",
      resource: JSON.stringify({ runId: review.runId }),
      files: review.files.map(
        ({
          before: _before,
          after: _after,
          beforeImage: _bi,
          afterImage: _ai,
          ...file
        }) => ({
          ...file,
          resource: JSON.stringify({ runId: review.runId, path: file.path }),
        }),
      ),
      added: review.added,
      removed: review.removed,
      ...(review.incomplete ? { incomplete: true } : {}),
    };
  }
  async load(context: Pick<ToolContext, "projectId" | "sessionId">, runId: string): Promise<ChangeReview> {
    const active = this.active.get(context.sessionId);
    if (active?.runId === runId && active.projectId === context.projectId)
      return structuredClone(active);
    const target = this.path(context.sessionId, runId);
    const review = JSON.parse(await readFile(target, "utf8")) as ChangeReview;
    if (
      review.projectId !== context.projectId ||
      review.sessionId !== context.sessionId ||
      review.runId !== runId
    )
      throw new Error("Change review scope mismatch");
    review.recordedAt ??= (await stat(target)).mtimeMs;
    return review;
  }
  async history(context: Pick<ToolContext, "projectId" | "sessionId">) {
    const { sessionId, projectId } = context;
    if (this.deleted.has(sessionId)) return [];
    let history = this.histories.get(sessionId);
    if (!history) {
      history = this.readHistory(sessionId).catch((error) => {
        if (this.histories.get(sessionId) === history)
          this.histories.delete(sessionId);
        if ((error as NodeJS.ErrnoException).code !== "ENOENT")
          console.warn("Could not read change review history", error);
        return [];
      });
      this.histories.set(sessionId, history);
      if (this.histories.size > 30)
        this.histories.delete(this.histories.keys().next().value!);
    }
    return (await history).filter((entry) => entry.projectId === projectId);
  }

  private async readHistory(sessionId: string): Promise<ReviewTurn[]> {
    const directory = dirname(this.path(sessionId, ""));
    const candidates: { path: string; modified: number }[] = [];
    const entries = await readdir(directory);
    for (const name of entries) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
      const path = join(directory, name);
      const info = await stat(path).catch(() => undefined);
      if (info?.isFile()) candidates.push({ path, modified: info.mtimeMs });
    }
    const turns: ReviewTurn[] = [];
    for (const { path, modified } of candidates.sort((a, b) =>
      b.modified - a.modified,
    ).slice(0, 20)) {
      try {
        const review = JSON.parse(await readFile(path, "utf8")) as ChangeReview;
        if (review.sessionId !== sessionId || !review.runId || !review.files.length)
          continue;
        turns.push({
          repositories:review.files.reduce<Record<string,number>>((counts,file)=>{
            const id=file.repositoryId ?? ".";
            counts[id]=(counts[id]??0)+1;
            return counts;
          },{}),
          runId: review.runId,
          projectId: review.projectId,
          recordedAt: review.recordedAt ?? modified,
          files: review.files.length,
        });
      } catch {
        // An unreadable snapshot should not hide the rest of the history.
      }
    }
    return turns.sort((a, b) => b.recordedAt - a.recordedAt);
  }
  async current(
    context: ToolContext,
    scope: ReviewScope = { kind: "uncommitted" },
    rootHint?: string,
    optionsHint?: GitReviewOptions,
    headHint?: string,
    additions?: Map<string, ChangedFile>,
  ): Promise<ChangeReview> {
    const root = rootHint ?? (await repository(context).catch(() => undefined));
    if (!root) {
      if (!["turn", "uncommitted"].includes(scope.kind))
        throw Error("Git comparison is unavailable in this workspace");
      const latest = await readFile(
        join(dirname(this.path(context.sessionId, "")), "latest.json"),
        "utf8",
      ).then(
        (value) => JSON.parse(value) as { runId: string },
        () => undefined,
      );
      if (latest) return this.load(context, latest.runId);
      return {
        projectId: context.projectId,
        sessionId: context.sessionId,
        runId: "",
        files: [],
        added: 0,
        removed: 0,
      };
    }
    let head = headHint ?? await headOf(root, context.signal),
      targetRef: string | undefined;
    let comparison: string[] = ["diff"];
    if (!head && scope.kind === "uncommitted") comparison.push("--cached");
    if (scope.kind === "staged") {
      targetRef = "INDEX";
      comparison.push("--cached");
    }
    if (scope.kind === "unstaged") head = "INDEX";
    if (scope.kind === "commit" || scope.kind === "branch") {
      const options = optionsHint ?? (await reviewOptions(context, root));
      const list =
        scope.kind === "commit" ? options?.commits : options?.branches;
      if (!scope.ref || !list?.some((item) => item.ref === scope.ref))
        throw Error("Selected revision is unavailable");
      if (scope.kind === "commit") {
        targetRef = scope.ref;
        head = (
          await git(
            root,
            ["rev-list", "--parents", "-n", "1", scope.ref],
            context.signal,
          )
        )
          .trim()
          .split(" ")[1];
        if (!head) comparison = ["diff-tree", "--root", "--no-commit-id", "-r"];
      } else {
        if (!head) throw Error("Create a commit before comparing branches");
        targetRef = head;
        head = (
          await git(root, ["merge-base", "HEAD", scope.ref], context.signal)
        ).trim();
      }
    }
    const revisions =
      comparison[0] === "diff-tree"
        ? [targetRef!]
        : [
            ...(head && head !== "INDEX" ? [head] : []),
            ...(targetRef && targetRef !== "INDEX" ? [targetRef] : []),
          ];
    const command = [
      ...comparison,
      "--raw",
      "--numstat",
      "-z",
      "--find-renames",
      "--find-copies",
      ...revisions,
      "--",
    ];
    const [output, untracked] = await Promise.all([
      git(root, command, context.signal),
      !targetRef
        ? git(
            root,
            ["ls-files", "-z", "--others", "--exclude-standard"],
            context.signal,
          )
        : "",
    ]);
    const changes = new Map(parseGitChangeList(output).map((entry) => [entry.path, entry]));
    const paths = [
      ...new Set([...changes.keys(), ...untracked.split("\0").filter(Boolean)]),
    ];
    const summarize = async (path: string): Promise<ChangedFile | undefined> => {
      const entry = changes.get(path);
      if (entry && (entry.binary || entry.added !== undefined) && (head || targetRef)) {
        const { status, oldPath, binary, added = 0, removed = 0 } = entry;
        return {
          path,
          status: status === "added" || status === "deleted" ? status : "modified",
          added,
          removed,
          ...(binary ? { unavailable: "binary" } : {}),
          ...(status === "renamed" || status === "copied" ? { oldPath, pathChange: status } : {}),
        };
      }
      const file = changed(path, null, await workingFile(root, path));
      if (file) {
        // A small overview needs this exact content again. Keep it only in
        // the caller's request, never in the committed base cache.
        if (!entry && paths.length <= 8 && file.after !== undefined)
          additions?.set(path, { ...file });
        delete file.before;
        delete file.after;
        delete file.beforeImage;
        delete file.afterImage;
      }
      return file;
    };
    // Untracked paths need workspace I/O. Bound memory and keep Git's order
    // even when individual reads complete out of order.
    const files: ChangedFile[] = [];
    const limited = paths.slice(0, 2000);
    for (let i = 0; i < limited.length; i += 8) {
      context.signal.throwIfAborted();
      const batch = await Promise.all(limited.slice(i, i + 8).map(summarize));
      for (const file of batch) if (file) files.push(file);
    }
    return {
      projectId: context.projectId,
      sessionId: context.sessionId,
      runId: "",
      files,
      ...(head ? { baseHead: head } : {}),
      ...(targetRef ? { targetRef } : {}),
      added: files.reduce((sum, file) => sum + file.added, 0),
      removed: files.reduce((sum, file) => sum + file.removed, 0),
      ...(paths.length > 2000 ? { incomplete: true } : {}),
    };
  }
  // Reuse only committed text. The working tree and index must be read
  // again even when two sessions inspect the same path in rapid succession.
  private readonly baseFiles = new Map<string, Content>();

  overviewBlobs(
    context: ToolContext,
    root: string,
    head: string | undefined,
    files: ChangedFile[],
  ): OverviewBlobs | undefined {
    if (!head || !isCommit(head)) return;
    const paths = new Set<string>();
    for (const file of files) {
      if (file.status === "added") continue;
      const path = file.oldPath ?? file.path;
      // Images retain their larger, per-file byte allowance.
      if (contentLimit(path) !== FILE_LIMIT) continue;
      if (!this.baseFiles.has(JSON.stringify([context.projectId, root, head, path]))) paths.add(path);
    }
    if (!paths.size) return;
    // Older Git or host versions can lack filtered batches or pipe input.
    // Fall back to individual size-checked reads, never a partial batch.
    return gitBlobs(root, head, [...paths], FILE_LIMIT, context.signal).catch(() => undefined);
  }

  private async baseFile(
    context: ToolContext, root: string, head: string | undefined, path: string,
    batch?: OverviewBlobs,
  ) {
    context.signal.throwIfAborted();
    if (!head || !isCommit(head))
      return headFile(root, head, path, context.signal, true);
    const key = JSON.stringify([context.projectId, root, head, path]);
    const cached = this.baseFiles.get(key);
    if (cached) return cached;
    const blob = batch && (await batch)?.get(path);
    context.signal.throwIfAborted();
    if (blob === "large") return { hash: head + ":" + path, unavailable: "large" };
    const value = blob ? content(blob) : await headFile(root, head, path, context.signal, true);
    context.signal.throwIfAborted();
    if (value?.text !== undefined && value.text.length <= 256 * 1024) {
      this.baseFiles.set(key, value);
      if (this.baseFiles.size > 32) this.baseFiles.delete(this.baseFiles.keys().next().value!);
    }
    return value;
  }

  async currentFile(
    context: ToolContext,
    review: ChangeReview,
    path: string,
    rootHint?: string,
    batch?: OverviewBlobs,
  ) {
    const file = review.files.find((file) => file.path === path);
    if (!file) throw new Error("File is not in this review");
    if (review.runId) return review.files.find((file) => file.path === path);
    const root = rootHint ?? (await repository(context));
    const [before, after] = await Promise.all([
      file.status === "added"
        ? null
        : this.baseFile(context, root, review.baseHead, file.oldPath ?? path, batch),
      file.status === "deleted"
        ? null
        : review.targetRef
          ? headFile(root, review.targetRef, path, context.signal, true)
          : workingFile(root, path),
    ]);
    const detail = changed(
      path,
      before,
      after,
      !!file.oldPath,
      !review.targetRef && before && after ? file : undefined,
    );
    return detail && file.oldPath
      ? { ...detail, oldPath: file.oldPath, pathChange: file.pathChange }
      : detail;
  }
  async latest(context: ToolContext, repositoryId?: string): Promise<ChangeReview | undefined> {
    if (repositoryId) {
      const turns = await this.history(context);
      const turn = turns.find(item => item.repositories?.[repositoryId]);
      return turn ? this.load(context, turn.runId) : undefined;
    }
    const index = await readFile(
      join(dirname(this.path(context.sessionId, "")), "latest.json"),
      "utf8",
    ).then(
      (value) => JSON.parse(value) as { runId: string },
      () => undefined,
    );
    return index ? this.load(context, index.runId) : undefined;
  }
}
