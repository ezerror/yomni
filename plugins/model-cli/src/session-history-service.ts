import { lstat, realpath, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, posix, relative, sep, win32 } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { abortable } from "@yomni/plugin-sdk";
import type {
  AgentSessionHistoryAction, AgentSessionHistoryEntry,
  AgentSessionHistoryPage, AgentSessionHistoryQuery,
} from "@yomni/contracts/model-cli";
import { historyAgents, historyCompanion, historyFingerprint, scanSessionHistory, type HistoryFileCache, type HistoryFileSnapshot, type HistoryRecord } from "./session-history";
import { hasNativeTarget, resumeCommand, sessionResume, sessionTerminalFork, type HistoryResume } from "./session-history-resume";
import { historyDisplayText } from "./session-history-text";
import { historyMessagePage, linkHistoryAppend, originalPromptChunk, type HistoryDetails, type MessageCursor } from "./session-history-page";
import { codexRolloutPath, transcriptStream } from "./codex-rollout";
import { openTranscript, readTranscriptRange, transcriptIdentity, transcriptVersion } from "./transcript-range";
import { physicalThread } from "./codex-lineage";
import { kimiIndexVersion } from "./kimi-history";

export interface HistoryWorkspace {
  path: string;
  projectId?: string;
  projectName: string;
  worktree?: string;
  resourceId?: string;
}

export interface HistoryChatSource { agent: string; root: string }

export function matchesHistoryChatSource(record: HistoryRecord, source: HistoryChatSource) {
  return source.agent === record.entry.agent &&
    !relative(source.root, record.database ? dirname(record.path) : record.root);
}

export interface HistoryContext {
  platform?: NodeJS.Platform;
  sessionId?: string | undefined;
  signal: AbortSignal;
  projectId?: string | undefined;
  workspacePath?: string | undefined;
  workspaces?: readonly HistoryWorkspace[];
  chatSources?: readonly HistoryChatSource[];
  canBindWorkspace?: boolean;
  canNavigate?: boolean;
}

export interface HistoryActionResult {
  text?: string;
  workspace?: string;
  launch?: HistoryResume | undefined;
  launchWorkspace?: HistoryWorkspace | undefined;
  launchRecord?: HistoryRecord;
  launchChatWorkspace?: HistoryWorkspace | undefined;
  currentWorktree?: boolean;
  conversation?: HistoryRecord;
  conversationWorkspace?: HistoryWorkspace | undefined;
  existingChat?: { record: HistoryRecord; projectId: string };
  jumpWorkspace?: HistoryWorkspace;
  reveal?: string;
  log?: string;
  truncated?: boolean;
}

export function inDirectory(root: string | undefined, cwd: string | undefined) {
  if (!root || !cwd || !isAbsolute(root) || !isAbsolute(cwd)) return false;
  const offset = relative(root, cwd);
  return !isAbsolute(offset) && offset !== ".." && !offset.startsWith(".." + sep);
}

const normalize = (value: string) => value.normalize("NFKC").toLocaleLowerCase();
const words = (value: string | undefined) => normalize(value?.slice(0, 240) ?? "").trim().split(/\s+/u).filter(Boolean);

function score(record: HistoryRecord, tokens: readonly string[]) {
  if (!tokens.length) return { rank: 0 };
  const { entry, messages } = record;
  const title = normalize(entry.title ?? "");
  const metadata = normalize([entry.agent, entry.cwd, entry.branch, entry.model].filter(Boolean).join(" "));
  let rank = 0;
  let match: string | undefined;
  for (const token of tokens) {
    if (title.includes(token)) { rank += 6; continue; }
    if (metadata.includes(token)) { rank += 3; continue; }
    let found = false;
    for (let index = messages.length - 1; index >= 0; index--) {
      const source = messages[index]!.text;
      if (!normalize(source).includes(token)) continue;
      const text = historyDisplayText(source);
      if (!text) continue;
      const start = normalize(text).indexOf(token);
      if (start < 0) continue;
      if (!match) {
        const left = Math.max(0, start - 45), right = Math.min(text.length, start + token.length + 100);
        match = (left ? "…" : "") + text.slice(left, right).replace(/\s+/g, " ") + (right < text.length ? "…" : "");
      }
      found = true;
      rank++;
      break;
    }
    if (!found) return;
  }
  return { rank, match };
}

// Match display scopes using the workspace's path rules. Never rewrite a path
// passed to a CLI or normalize the physical paths used for file operations.
function workspaceContains(context: HistoryContext, root?: string, cwd?: string, exact = false) {
  const platform = context.platform ?? process.platform;
  const path = platform === "win32" ? win32 : posix;
  if (!root || !cwd || !path.isAbsolute(root) || !path.isAbsolute(cwd)) return false;
  const offset = platform === "darwin"
    ? path.relative(root.normalize("NFC"), cwd.normalize("NFC"))
    : path.relative(root, cwd);
  return exact ? !offset : !path.isAbsolute(offset) && offset !== ".." && !offset.startsWith(".." + path.sep);
}

function locate(entry: AgentSessionHistoryEntry, context: HistoryContext) {
  const workspace = context.workspaces?.reduce<HistoryWorkspace | undefined>((best, item) =>
    workspaceContains(context, item.path, entry.cwd) &&
      (!best || workspaceContains(context, best.path, item.path)) ? item : best, undefined);
  const currentWorktree = workspaceContains(context, context.workspacePath, entry.cwd) &&
    (!workspace || workspace.projectId === context.projectId && workspaceContains(context, workspace.path, context.workspacePath));
  return {
    workspace,
    currentWorktree,
    project: workspace?.projectName,
    worktree: workspace?.worktree,
  };
}

export function historyChatWorkspace(record: HistoryRecord, context: HistoryContext) {
  if (!record.entry.cwd || !context.projectId) return;
  const candidates = context.workspaces?.filter((item) => (item.projectId === context.projectId || context.canNavigate) &&
    (!item.worktree || context.canBindWorkspace && item.resourceId) &&
    workspaceContains(context, item.path, record.entry.cwd, true));
  return candidates?.find((item) => item.projectId === context.projectId) ?? candidates?.[0];
}

function historyDestination(record: HistoryRecord, context?: HistoryContext) {
  if (!context?.projectId) return;
  const { workspace } = locate(record.entry, context);
  if (workspace?.projectId && (workspace.projectId === context.projectId || context.canNavigate))
    return workspace;
}

async function recordFingerprint(path: string, record: HistoryRecord) {
  const kimi = record.kimiFiles;
  const current = await historyFingerprint(path, kimi?.wire ?? historyCompanion(record.entry.agent, path),
    kimi ? await kimiIndexVersion(kimi.index) : undefined);
  return current?.fingerprint;
}

function movedCodexRollout(previous: HistoryRecord, current: HistoryRecord) {
  if (previous.entry.agent !== "codex" || current.entry.agent !== "codex" ||
      !previous.scanDirectory || !current.scanDirectory ||
      dirname(previous.scanDirectory.resolved) !== dirname(current.scanDirectory.resolved)) return false;
  const from = relative(previous.root, previous.path).split(sep);
  const to = relative(current.root, current.path).split(sep);
  const active = from[0] === "sessions" ? from : to;
  const archive = active === from ? to : from;
  if (archive.length !== 2 || archive[0] !== "archived_sessions" || active.length !== 5 ||
      active[0] !== "sessions" || !/^\d{4}\/\d{2}\/\d{2}$/.test(active.slice(1, 4).join("/"))) return false;
  const file = active[4]!.replace(/\.zst$/, "");
  return /^rollout-.+\.jsonl$/.test(file) && file === archive[1]!.replace(/\.zst$/, "");
}

// The scanner streams previews before it finishes. Keep its cache writes and
// eviction request private until the corresponding rows can be indexed.
function stageHistoryScan(cache: HistoryFileCache) {
  const writes = new Map<string, HistoryFileSnapshot>();
  let prune: (() => void) | undefined;
  const staged: HistoryFileCache = {
    read: path => writes.get(path) ?? cache.read(path),
    write: (path, fingerprint, records, codexBase) => writes.set(path, { fingerprint, records, ...(codexBase && { codexBase }) }),
    prune: (paths, agents) => { prune = () => cache.prune(paths, agents); },
  };
  async function commit(signal: AbortSignal) {
    const stale = new Set<string>();
    const pending = [...writes];
    for (let i = 0; i < pending.length; i += 8) {
      signal.throwIfAborted();
      await Promise.all(pending.slice(i, i + 8).map(async ([path, { fingerprint, records, codexBase }]) => {
        const record = records[0];
        if (!record && !codexBase) return;
        const current = record
          ? await recordFingerprint(path, record).catch(() => undefined)
          : (await historyFingerprint(path).catch(() => undefined))?.fingerprint;
        if (current !== fingerprint) stale.add(path);
      }));
    }
    signal.throwIfAborted();
    for (const [path, { fingerprint, records, codexBase }] of writes)
      if (!stale.has(path)) cache.write(path, fingerprint, records, codexBase);
    if (!stale.size) prune?.();
    return stale;
  }
  return { staged, commit };
}

export class SessionHistory {
  private readonly files = new Map<string, HistoryFileSnapshot>();
  private readonly records = new Map<string, HistoryRecord>();
  private readonly loaded = new Set<string>();
  private readonly following = new Map<string, { readers: number; stop(): void }>();
  private readonly scans = new Map<string, {
    state: { started: boolean; force: boolean; signal: AbortSignal };
    pending: Promise<void>;
  }>();
  private refreshedAt: string | undefined;
  private partial = false;
  private tail = Promise.resolve();
  private index: DatabaseSync | undefined;
  private readonly indexRows = new Map<string, number>();
  private nextIndexRow = 0;
  private readonly cache: HistoryFileCache = {
    read: (path) => this.files.get(path),
    write: (path, fingerprint, records, codexBase) => this.files.set(path, { fingerprint, records, ...(codexBase && { codexBase }) }),
    prune: (paths, agents) => {
      for (const [path, cached] of this.files)
        if (!paths.has(path) && (!cached.codexBase || agents.has("codex")) &&
            cached.records.every((record) => agents.has(record.entry.agent))) this.files.delete(path);
    },
  };

  constructor(
    private readonly scan = scanSessionHistory,
    private readonly onChanged?: () => void,
    private readonly ownedChats?: (signal: AbortSignal, agents: ReadonlySet<string>) => Promise<HistoryRecord[]>,
  ) {}

  private enqueue<T>(operation: () => Promise<T>) {
    const pending = this.tail.then(operation);
    this.tail = pending.then(() => {}, () => {});
    return pending;
  }

  private textIndex() {
    if (this.index) return this.index;
    const database = new DatabaseSync(":memory:");
    try {
      database.exec("CREATE VIRTUAL TABLE transcript USING fts5(key UNINDEXED, text, tokenize='trigram case_sensitive 1')");
      this.index = database;
      return database;
    } catch (error) {
      database.close();
      throw error;
    }
  }

  close() {
    for (const group of this.following.values()) group.stop();
    this.following.clear();
    this.closeIndex();
  }

  private closeIndex() {
    this.index?.close();
    this.index = undefined;
    this.indexRows.clear();
  }

  private writeIndex(changed: ReadonlySet<string>) {
    if (!changed.size) return;
    const keys = this.index ? changed : new Set(this.records.keys());
    const db = this.textIndex();
    const remove = db.prepare("DELETE FROM transcript WHERE rowid = ?");
    const insert = db.prepare("INSERT INTO transcript(rowid, key, text) VALUES (?, ?, ?)");
    db.exec("BEGIN");
    try {
      for (const key of keys) {
        const existing = this.indexRows.get(key);
        if (existing !== undefined) remove.run(existing);
        const record = this.records.get(key);
        if (!record || record.parentId) { this.indexRows.delete(key); continue; }
        const { entry } = record;
        const id = existing ?? ++this.nextIndexRow;
        insert.run(id, key, normalize([
          entry.title, entry.agent, entry.cwd, entry.branch, entry.model,
          ...record.messages.map((message) => message.text),
        ].filter(Boolean).join("\n")));
        this.indexRows.set(key, id);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  private updateIndex(changed: ReadonlySet<string>) {
    try {
      this.writeIndex(changed);
    } catch {
      // Metadata and details still work when the bundled SQLite lacks trigram FTS.
      this.closeIndex();
    }
  }

  refresh(context: HistoryContext, agents: readonly string[] = historyAgents, force = false) {
    context.signal.throwIfAborted();
    const selected = new Set(agents.filter((agent) => (historyAgents as readonly string[]).includes(agent)));
    const selection = [...selected].sort().join(",");
    const inProgress = this.scans.get(selection);
    // A running scan may already have enumerated the directory before a
    // new fork appeared. Only share forced refreshes that are still queued.
    if (inProgress && !inProgress.state.signal.aborted &&
        (!force || (inProgress.state.force && !inProgress.state.started)))
      return abortable(inProgress.pending, context.signal);
    const loaded = () => [...selected].every((agent) => this.loaded.has(agent));
    if (!force && loaded()) return;
    const state = { started: false, force, signal: context.signal };
    const pending = this.enqueue(async () => {
      state.started = true;
      context.signal.throwIfAborted();
      if (!force && loaded()) return;
      const changed = new Set<string>();
      const update = (record: HistoryRecord) => {
        const key = record.entry.key;
        if (this.records.get(key) === record) return false;
        this.records.set(key, record);
        changed.add(key);
        return true;
      };
      const preview = new Map<string, HistoryRecord>();
      let lastUpdate = -Infinity;
      let previewChanged = false;
      const { staged, commit } = stageHistoryScan(this.cache);
      let scanning = true;
      const publish = (records: readonly HistoryRecord[]) => {
        if (!scanning || context.signal.aborted) return;
        for (const record of records) {
          // Keep previously indexed agents on a single generation throughout refresh.
          if (this.loaded.has(record.entry.agent)) continue;
          const key = record.entry.key;
          const previous = preview.get(key);
          if (previous && previous.entry.updatedAt >= record.entry.updatedAt) continue;
          preview.set(key, record);
          if (update(record) && !record.parentId) previewChanged = true;
        }
        const now = performance.now();
        if (previewChanged && now - lastUpdate >= 240) {
          previewChanged = false;
          lastUpdate = now;
          this.onChanged?.();
        }
      };
      let result;
      try {
        result = await this.scan(context.signal, undefined, undefined, selected, staged, publish);
        context.signal.throwIfAborted();
        if (this.ownedChats) {
          try { result.records.push(...await this.ownedChats(context.signal, selected)); }
          catch { context.signal.throwIfAborted(); result.partial = true; }
        }
        const stale = await commit(context.signal);
        if (stale.size) {
          result.partial = true;
          result.records = result.records.filter(record => record.ownedChat || !stale.has(record.path));
        }
      } catch (error) {
        for (const key of preview.keys()) this.records.delete(key);
        throw error;
      } finally {
        scanning = false;
      }
      // Keep the other agents available to already-open panels.
      const replacement = new Map<string, HistoryRecord>();
      for (const record of result.records)
        if (!replacement.has(record.entry.key)) replacement.set(record.entry.key, record);
      for (const [key, record] of this.records) {
        if (selected.has(record.entry.agent) && !replacement.has(key)) {
          this.records.delete(key);
          changed.add(key);
        }
      }
      for (const record of replacement.values()) update(record);
      this.updateIndex(changed);
      for (const agent of selected) this.loaded.add(agent);
      this.refreshedAt = new Date().toISOString();
      this.partial = result.partial;
    }).finally(() => {
      if (this.scans.get(selection)?.state === state) this.scans.delete(selection);
      this.onChanged?.();
    });
    this.scans.set(selection, { state, pending });
    return pending;
  }

  async query(query: AgentSessionHistoryQuery, context: HistoryContext, refresh = false): Promise<AgentSessionHistoryPage> {
    const selected = new Set(query.agents ?? historyAgents);
    await this.refresh(context, [...selected], refresh);
    context.signal.throwIfAborted();
    return this.page(query, context);
  }

  page(query: AgentSessionHistoryQuery, context: HistoryContext, limit = 50): AgentSessionHistoryPage {
    const selected = new Set(query.agents ?? historyAgents);
    const workspaces = [...(context.workspaces ?? [])].sort((a, b) => b.path.length - a.path.length);
    const tokens = words(query.text);
    const indexedTerms = tokens.filter((token) => [...token].length >= 3);
    const candidates = indexedTerms.length && this.index && !this.scans.size ? new Set(
      this.index.prepare("SELECT key FROM transcript WHERE transcript MATCH ?")
        .all(indexedTerms.map((token) => '"' + token.replaceAll('"', '""') + '"').join(" AND "))
        .map((item) => item.key),
    ) : undefined;
    const results: { entry: AgentSessionHistoryEntry; rank: number }[] = [];
    for (const record of this.records.values()) {
      const { entry } = record;
      if (record.ownedChat && record.ownedChat.projectId !== context.projectId && !context.canNavigate) continue;
      if (record.parentId || candidates && !candidates.has(entry.key) ||
        !selected.has(entry.agent) || query.hideEmpty && entry.messageCount === 0) continue;
      const location = locate(entry, { ...context, workspaces });
      if (query.scope === "workspace" && !location.currentWorktree) continue;
      if (query.scope === "project" && !(location.currentWorktree ||
        context.projectId && location.workspace?.projectId === context.projectId)) continue;
      const hit = score(record, tokens);
      if (!hit) continue;
      results.push({
        entry: {
          ...entry,
          currentWorktree: location.currentWorktree,
          ...(location.project ? { project: location.project } : {}),
          ...(location.worktree ? { worktree: location.worktree } : {}),
          ...(hit.match ? { match: hit.match } : {}),
        },
        rank: hit.rank,
      });
    }
    results.sort((a, b) =>
      (query.sort === "created" ? (b.entry.createdAt ?? b.entry.updatedAt).localeCompare(a.entry.createdAt ?? a.entry.updatedAt)
        : query.sort === "relevance" ? b.rank - a.rank : 0) ||
      b.entry.updatedAt.localeCompare(a.entry.updatedAt) ||
      a.entry.key.localeCompare(b.entry.key));
    const offset = typeof query.offset === "number" && Number.isSafeInteger(query.offset) ? Math.max(0, query.offset) : 0;
    return {
      entries: results.slice(offset, offset + limit).map(({ entry }) => ({
        ...entry, actions: this.actions(this.record(entry.key), context),
      })),
      agents: historyAgents,
      total: results.length,
      ...(this.refreshedAt ? { refreshedAt: this.refreshedAt } : {}),
      partial: this.partial,
    };
  }

  private record(key: string): HistoryRecord {
    const record = this.records.get(key);
    if (!record) throw new Error("Session is no longer indexed");
    return record;
  }

  /** Only a visible tail is live. Share one reader between views of the same
   * session. Never advance the fingerprint of the whole database for a single
   * detail read: handoff and explicit refresh still verify all native rows. */
  followLatest(key: string): (() => void) | undefined {
    const source = this.records.get(key);
    if (!source?.database || source.entry.agent !== "opencode") return;
    let group = this.following.get(key);
    if (!group) {
      const lifetime = new AbortController();
      const { signal } = lifetime;
      let timer: ReturnType<typeof setTimeout>;
      let version = this.files.get(source.path)?.fingerprint;
      const check = async () => {
        const current = this.records.get(key);
        if (signal.aborted || !current || current.path !== source.path ||
            current.id !== source.id || !current.database) return;
        const fingerprint = await recordFingerprint(current.path, current);
        if (!fingerprint || fingerprint === version || signal.aborted) return;
        const { readHistoryDatabase } = await import("./session-history-database");
        signal.throwIfAborted();
        const [next] = readHistoryDatabase("opencode", current.path, signal, current.id);
        if (await recordFingerprint(current.path, current) !== fingerprint || signal.aborted) return;
        if (next && next.entry.key !== key) return;
        version = fingerprint;
        if (isDeepStrictEqual(current, next)) return;
        if (next) {
          linkHistoryAppend(current, next);
          this.records.set(key, next);
        } else this.records.delete(key);
        this.updateIndex(new Set([key]));
        this.onChanged?.();
      };
      const schedule = () => {
        if (signal.aborted) return;
        timer = setTimeout(() => {
          // Keep the last coherent page across WAL rotations or a temporary
          // database lock. Serialize with scans, handoff and index replacement.
          void this.enqueue(check).catch(() => {}).finally(schedule);
        }, 1000);
        timer.unref?.();
      };
      group = { readers: 0, stop() { lifetime.abort(); clearTimeout(timer); } };
      this.following.set(key, group);
      schedule();
    }
    group.readers++;
    let closed = false;
    return () => {
      if (closed) return;
      closed = true;
      if (--group.readers === 0 && this.following.get(key) === group) {
        this.following.delete(key);
        group.stop();
      }
    };
  }

  promptChunk(key: string, version: string, offset: number) {
    return originalPromptChunk(this.record(key), version, offset);
  }

  details(key: string, context?: HistoryContext, cursor?: MessageCursor): HistoryDetails {
    const record = this.record(key);
    return {
      entry: record.entry,
      ...historyMessagePage(record, cursor),
      subagents: [...this.records.values()].filter((item) =>
        item.parentId === record.id && item.root === record.root && item.entry.agent === record.entry.agent,
      ).map((item) => item.entry),
      actions: this.actions(record, context),
    };
  }

  private actions(record: HistoryRecord, context?: HistoryContext): AgentSessionHistoryAction[] {
    const actions: AgentSessionHistoryAction[] = ["copy-id", "copy-path"];
    if (record.ownedChat) {
      if (record.ownedChat.projectId === context?.projectId || context?.canNavigate)
        actions.unshift("continue","resume-chat");
      actions.push("reveal-log");
      return actions;
    }
    const target = historyDestination(record, context);
    const current = context && locate(record.entry, context).currentWorktree;
    const canSwitch = context?.canBindWorkspace && !!target?.resourceId;
    if (sessionResume(record)) {
      if (current || canSwitch) {
        actions.unshift("resume");
        if (sessionTerminalFork(record)) actions.splice(1, 0, "fork-terminal");
      }
      actions.push("copy-command");
    }
    if (context?.projectId && context.chatSources && record.messages.length) {
      if (!record.parentId && hasNativeTarget(record) && historyChatWorkspace(record, context) &&
        context.chatSources.some((source) => matchesHistoryChatSource(record, source))) actions.unshift("resume-chat");
      actions.push("handoff");
    }
    if (actions.includes("resume") || actions.includes("resume-chat")) actions.unshift("continue");
    if (!current && canSwitch) actions.unshift("jump-workspace");
    if (!record.database) actions.push("open-log");
    actions.push("reveal-log");
    if (record.entry.cwd && isAbsolute(record.entry.cwd)) actions.push("open-workspace");
    if (this.canDelete(record)) actions.push("delete");
    return actions;
  }

  private canDelete(record: HistoryRecord) {
    if (record.entry.agent !== "codex" || record.hasCompressedTwin || record.parentId ||
        basename(dirname(record.path)) !== "archived_sessions") return false;
    const physical = physicalThread(record.path) ?? record.id;
    if (!this.files.has(record.path)) return false;
    for (const [path, file] of this.files) {
      if (path === record.path) continue;
      const base = file.codexBase;
      if (base?.root === record.root && ("id" in base ? base.id === physical.toLowerCase() : base.pendingUntil > Date.now()))
        return false;
      if (file.records.some(item => item.entry.key === record.entry.key ||
          (item.root === record.root && (item.parentId === record.id || item.codexAncestors?.includes(physical)))))
        return false;
    }
    return true;
  }

  private async checkDirectory(record: HistoryRecord) {
    const directory = record.scanDirectory;
    if (directory && (await realpath(directory.path).catch(() => undefined)) !== directory.resolved)
      throw new Error("Transcript directory changed. Refresh history.");
  }

  private async checkedPath(record: HistoryRecord, deleting = false) {
    await this.checkDirectory(record);
    const file = await lstat(record.path);
    const resolvedPath = await realpath(record.path);
    const resolvedRoot = !deleting && record.scanDirectory ? record.scanDirectory.resolved
      : await realpath(record.database ? dirname(record.root) : record.root);
    if (!file.isFile() || file.isSymbolicLink() || !inDirectory(resolvedRoot, resolvedPath))
      throw new Error("Transcript is unavailable");
    return { file, resolvedPath };
  }

  async perform(key: string, action: AgentSessionHistoryAction, context: HistoryContext): Promise<HistoryActionResult> {
    context.signal.throwIfAborted();
    let record = this.record(key);
    // Previews are searchable immediately, but cannot start a session or
    // export a path until the scan has validated and selected its final rows.
    if (!this.loaded.has(record.entry.agent)) {
      const scan = [...this.scans].find(([agents]) => agents.split(",").includes(record.entry.agent));
      if (!scan) throw new Error("Transcript changed. Refresh history.");
      await abortable(scan[1].pending, context.signal);
      record = this.record(key);
    }
    if (action !== "copy-id") await this.checkDirectory(record);
    if (action === "delete") {
      if (!this.canDelete(record)) throw new Error("This session action is unavailable");
      const fingerprint = this.files.get(record.path)?.fingerprint;
      // A new fork can depend on a file without changing the file itself.
      await this.refresh(context, ["codex"], true);
      return this.enqueue(() => {
        if (this.partial || this.record(key).path !== record.path ||
            this.files.get(record.path)?.fingerprint !== fingerprint)
          throw new Error("Transcript changed. Refresh before deleting.");
        return this.deleteRecord(key, context.signal);
      });
    }
    if (action !== "copy-id" && !record.ownedChat) {
      const candidate = record.entry.agent === "codex" ? await codexRolloutPath(record.path) : record.path;
      const status = async (item: HistoryRecord) => {
        const cached = this.files.get(item.path);
        if (!cached) return "unchanged";
        try {
          return await recordFingerprint(item.path, item) === cached.fingerprint ? "unchanged" : "changed";
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          return "missing";
        }
      };
      const state = candidate === record.path ? await status(record) : "changed";
      if (state !== "unchanged" || record.codexAncestors?.length) {
        // A fork can be unchanged while its parent has moved or been rewritten.
        const previous = record;
        await this.refresh(context, [record.entry.agent], true);
        record = this.record(key);
        if (record.root !== previous.root || record.id !== previous.id ||
            (record.path !== candidate && !(state === "missing" && movedCodexRollout(previous, record))) ||
            await status(record) !== "unchanged")
          throw new Error("Transcript changed. Refresh history.");
      }
    }
    const actions = this.actions(record, context);
    if (!actions.includes(action))
      throw new Error("This session action is unavailable");
    if (action === "copy-id") return { text: record.id };
    if (action === "copy-path") return { text: record.path };
    const launch = sessionResume(record);
    if (action === "copy-command" && launch) return { text: resumeCommand(launch) };
    if (action === "open-workspace" && record.entry.cwd) return { workspace: record.entry.cwd };
    const destination = historyDestination(record, context);
    if (action === "jump-workspace" && destination) return { jumpWorkspace: destination };
    const readingLog = action === "open-log" || action === "reveal-log";
    const { file, resolvedPath } = await this.checkedPath(
      readingLog && record.logPath ? { ...record, path: record.logPath } : record,
    );
    const projectId = destination?.projectId ?? context.projectId;
    if (record.ownedChat && (action === "continue" || action === "resume-chat")) {
      const owner = record.ownedChat;
      return {conversation:record,existingChat:{record,projectId:owner.projectId},
        conversationWorkspace:{projectId:owner.projectId,path:record.entry.cwd!,projectName:""}};
    }
    const existingChat = (action === "continue" || action === "resume") && projectId && !record.parentId ? { record, projectId } : undefined;
    const chatWorkspace = actions.includes("resume-chat") ? historyChatWorkspace(record, context) : undefined;
    if (action === "resume" || action === "fork-terminal") return {
      launch: action === "fork-terminal" ? sessionTerminalFork(record) : launch,
      launchRecord: record,
      launchWorkspace: destination,
      launchChatWorkspace: action === "fork-terminal" ? undefined : chatWorkspace,
      currentWorktree: locate(record.entry, context).currentWorktree,
      ...(existingChat ? { existingChat } : {}),
    };
    if (action === "continue" || action === "resume-chat" || action === "handoff") return {
      conversation: record,
      ...(action !== "handoff" ? { conversationWorkspace: chatWorkspace } : {}),
      ...(existingChat ? { existingChat } : {}),
    };
    if (action === "reveal-log") return { reveal: resolvedPath };
    const { file: log, info } = await openTranscript(resolvedPath);
    try {
      if (resolvedPath.endsWith(".jsonl.zst")) {
        if (transcriptVersion(info) !== transcriptVersion(file))
          throw new Error("Transcript changed. Refresh history.");
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of transcriptStream(log, resolvedPath, file.size, context.signal)) {
          chunks.push(chunk);
          size += chunk.length;
          if (size > 200_000) break;
        }
        const bytes = Buffer.concat(chunks, Math.min(size, 200_000));
        return { log: new TextDecoder().decode(bytes, {stream:size > 200_000}), truncated: size > 200_000 };
      }
      const range = await readTranscriptRange(log, 0, transcriptIdentity(file), 200_000);
      if (range.reset || range.fileSize < file.size) throw new Error("Transcript changed. Refresh history.");
      return { log: new TextDecoder().decode(range.bytes, {stream:range.hasMore}), truncated: range.hasMore };
    } finally {
      await log.close();
    }
  }

  private async deleteRecord(key: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const record = this.record(key);
    if (!this.canDelete(record)) throw new Error("This session action is unavailable");
    const { file, resolvedPath } = await this.checkedPath(record, true);
    const saved = this.files.get(record.path);
    const current = transcriptVersion(file) + "//";
    if (!saved || saved.fingerprint !== current) throw new Error("Transcript changed. Refresh before deleting.");
    const twin = record.path.endsWith(".zst") ? record.path.slice(0, -4) : record.path + ".zst";
    if (await lstat(twin).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    })) throw new Error("Transcript changed. Refresh before deleting.");
    signal.throwIfAborted();
    await unlink(resolvedPath);
    this.records.delete(key);
    this.files.delete(record.path);
    this.updateIndex(new Set([key]));
    return {};
  }
}
