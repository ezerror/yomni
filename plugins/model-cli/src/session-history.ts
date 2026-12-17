import { createHash } from "node:crypto";
import { lstat, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { antigravityStep, antigravityWorkspaces } from "./antigravity-history";
import { snapshotLines, transcriptCursor } from "./transcript-lines";
import { openTranscript, transcriptVersion } from "./transcript-range";
import type { AgentSessionHistoryEntry, AgentSessionHistoryMessage } from "@yomni/contracts/model-cli";
import { agentMessagePreviewLine, clipHistoryText, historyDisplayText } from "./session-history-text";
import { isCodexInterruptNotice, transcriptStream } from "./codex-rollout";
import { CodexHistorySources, codexIndexLines, physicalThread } from "./codex-lineage";
import { readCodexTranscript } from "./protocols/codex-history-items";
import { codexImageLabel } from "./protocols/codex-user-content";
import { CodexTurnCursor } from "./protocols/codex-turn-identity";
import { CodexTextLog } from "./protocols/codex-text-log";
import { ClaudeReplyModel } from "./protocols/claude-reply-model";
import { clineHome, hermesHome } from "./native-session-home";
import { historyDocument } from "./history-document";
import { kimiIndex, kimiMessages, kimiState } from "./kimi-history";

type Json = Record<string, unknown>;
type JsonAgent = "jcode" | "kiro" | "cline" | "rovo" | "grok" | "devin" | "gemini" | "antigravity";
export type HistoryAgent = "codex" | "claude" | "pi" | "omp" | "prime-agent" | "openclaw" | "droid"
  | "codebuddy" | "qoder" | "copilot" | "cursor" | "kimi" | "muse" | "opencode" | "hermes" | "zcode" | JsonAgent;

export interface HistoryRecord {
  kimiFiles?: { wire: string; index: string };
  scanDirectory?: { path: string; resolved: string };
  entry: AgentSessionHistoryEntry;
  id: string;
  path: string;
  logPath?: string;
  root: string;
  messages: AgentSessionHistoryMessage[];
  parentId?: string;
  lastTurnId?: string;
  hasCompressedTwin?: true;
  codexAncestors?: readonly string[];
  database?: true;
  oversizedParts?: number;
  ownedChat?: { projectId: string; sessionId: string; profileId: string };
  antigravityOpeningAt?: number;
  skippedRecords?: ReturnType<typeof transcriptCursor>["skippedRecords"];
}

interface SessionData {
  cwd?: string | undefined;
  model?: string | undefined;
  branch?: string | undefined;
  title?: string | undefined;
  prompt?: string | undefined;
  createdAt?: string | undefined;
  parentId?: string | undefined;
  lastTurnId?: string | undefined;
  messages: AgentSessionHistoryMessage[];
}

function object(value: unknown): Json {
  return value && typeof value === "object" ? value as Json : {};
}

function string(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function contentText(content: unknown): string | undefined {
  if (!Array.isArray(content)) return string(content);
  return string(content.map((part) => string(part) ?? string(object(part).text) ?? "").filter(Boolean).join("\n"));
}

function historyMessage(role: unknown, text: string | undefined): AgentSessionHistoryMessage | undefined {
  if (role !== "user" && role !== "assistant" || !text) return;
  if (role === "user" && /^\s*(<environment_context>|# AGENTS\.md|<permissions instructions>|<local-command-)/.test(text)) return;
  return { role, text };
}

function addMessage(messages: AgentSessionHistoryMessage[], role: unknown, text: string | undefined) {
  const value = historyMessage(role, text);
  if (value) messages.push(value);
}

export function sessionRecord(
  agent: HistoryAgent,
  root: string,
  path: string,
  id: string,
  updatedAt: Date,
  data: SessionData,
): HistoryRecord {
  let summary: string | undefined;
  let prompt = data.prompt;
  for (const message of data.messages) {
    if (message.role !== "user") continue;
    summary = historyDisplayText(message.text);
    if (summary) {
      prompt = message.text;
      break;
    }
  }
  summary ??= historyDisplayText(data.prompt);
  const title = clipHistoryText(historyDisplayText(data.title) ?? summary, 160);
  let preview: string | undefined;
  let previewRole: AgentSessionHistoryMessage["role"] = "assistant";
  for (let index = data.messages.length - 1; index >= 0 && !preview; index--) {
    const message = data.messages[index]!;
    if (message.role === "assistant") preview = agentMessagePreviewLine(message.text).line;
  }
  if (!preview && prompt) {
    preview = agentMessagePreviewLine(prompt).line;
    previewRole = "user";
  }
  const timestamp = data.createdAt ? Date.parse(data.createdAt) : NaN;
  return {
    id, path, root, messages: data.messages,
    ...(data.parentId ? { parentId: data.parentId } : {}),
    ...(data.lastTurnId ? { lastTurnId: data.lastTurnId } : {}),
    entry: {
      agent,
      key: createHash("sha256").update(JSON.stringify([agent, root, id])).digest("hex"),
      updatedAt: updatedAt.toISOString(),
      createdAt: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : updatedAt.toISOString(),
      messageCount: data.messages.length,
      ...(data.cwd ? { cwd: data.cwd } : {}),
      ...(data.model ? { model: data.model } : {}),
      ...(data.branch ? { branch: data.branch } : {}),
      ...(title ? { title } : {}),
      ...(preview ? { preview, previewRole } : {}),
    },
  };
}

const grokPromptReasons = new Set([
  "interjection", "scheduler_fired", "agent_message", "parent_agent_message", "parent_human_message",
]);

function grokMessage(row: Json, messages: AgentSessionHistoryMessage[]) {
  if (row.type !== "user" && row.type !== "assistant") return;
  const reason = string(row.synthetic_reason);
  if (row.type === "user" && reason && !grokPromptReasons.has(reason)) return;
  const content = Array.isArray(row.content) ? row.content.filter(block =>
    !object(block).type || object(block).type === "text") : row.content;
  const raw = contentText(content);
  if (!raw) return;
  const query = /<user_query>/i.exec(raw);
  const text = query ? raw.slice(query.index + query[0].length).split(/<\/user_query>/i, 1)[0]?.trim() : raw.trim();
  if (row.type === "user" && text && /^<user_info[ >]/i.test(text)) return;
  addMessage(messages, row.type, text);
}

type Cursor = ReturnType<typeof transcriptCursor> & { codexBase?: CodexBase };

async function readPairedTranscript(path: string, signal: AbortSignal, agent: "kiro" | "grok", cursor: Cursor) {
  const messages: AgentSessionHistoryMessage[] = [];
  const { file, info } = await openTranscript(path);
  try {
    if (!info.size) return messages;
    const stream = file.createReadStream({ autoClose: false, end: info.size - 1, signal });
    try {
      for await (const line of snapshotLines(stream, cursor, signal)) {
        signal.throwIfAborted();
        let row: Json;
        try { row = object(JSON.parse(line)); } catch { continue; }
        if (agent === "grok") {
          grokMessage(row, messages);
          continue;
        }
        if (row.kind !== "Prompt" && row.kind !== "AssistantMessage") continue;
        const content = object(row.data).content;
        if (!Array.isArray(content)) continue;
        const blocks = content.map(object).map(block => block.kind === "text" ? string(block.data) :
          block.kind === "json" ? JSON.stringify(block.data) : undefined);
        addMessage(messages, row.kind === "Prompt" ? "user" : "assistant", contentText(blocks));
      }
    } finally {
      stream.destroy();
    }
    return messages;
  } finally {
    await file.close();
  }
}

async function readMetadata(path: string, agent: JsonAgent, root: string, signal: AbortSignal, cursor: Cursor, logPath?: string) {
  const { file, info: stat } = await openTranscript(path);
  try {
    if (stat.size > 16 * 1024 * 1024) return;
    const source = await file.readFile({ encoding: "utf8", signal });
    let row: Json;
    try {
      const value: unknown = JSON.parse(source);
      if (!value || typeof value !== "object" || Array.isArray(value)) return;
      row = object(value);
    } catch {
      return;
    }
    const name = basename(path, ".json");
    const parent = basename(dirname(path));
    let cwd = string(row.cwd);
    let model = string(row.model);
    let title = string(row.title);
    let prompt: string | undefined;
    let branch: string | undefined;
    let id = name;
    let messages: AgentSessionHistoryMessage[] = [];
    const conversation = row.messages ?? row.steps ?? row.conversation;
    if (Array.isArray(conversation)) {
      for (const value of conversation) {
        const item = object(value);
        const role = item.role ?? item.source ?? item.type;
        addMessage(messages, role === "gemini" || role === "agent" ? "assistant" : role,
          contentText(object(item.message).content ?? item.content ?? item.message ?? item.text));
      }
    }
    if (agent === "jcode") {
      id = string(row.id) ?? string(row.session_id) ?? name;
      cwd = string(row.working_dir) ?? string(row.working_directory);
      title = string(row.custom_title) ?? title;
      const first = Array.isArray(row.messages)
        ? row.messages.map(object).find((message) => message.role === "user")
        : undefined;
      prompt = contentText(first?.content);
    } else if (agent === "kiro") {
      if (string(row.parent_session_id)) return;
      model = string(object(object(object(row.session_state).rts_model_state).model_info).model_id);
    } else if (agent === "cline") {
      id = string(row.session_id) ?? parent;
      cwd ??= string(row.workspace_root);
      prompt = string(row.prompt);
    } else if (agent === "grok") {
      const info = object(row.info);
      id = string(info.id) ?? parent;
      cwd = string(info.cwd);
      title = string(row.generated_title) ?? string(row.session_summary);
      model = string(row.current_model_id);
      branch = string(row.head_branch);
    } else if (agent === "devin") {
      if (!Array.isArray(row.steps)) return;
      id = string(row.session_id) ?? string(row.sessionId) ?? name;
      cwd = string(row.working_directory);
      const config = object(row.agent);
      model = string(config.model_name) ?? string(config.model) ?? string(row.generation_model);
      const first = row.steps.map(object).find((step) => step.source === "user" || step.role === "user");
      prompt = contentText(object(first?.message).content ?? first?.message ?? first?.text ?? first?.content);
    } else if (agent === "gemini" || agent === "antigravity") {
      if (!Array.isArray(conversation)) return;
      id = string(row.sessionId) ?? string(row.id) ?? name;
      cwd ??= string(row.projectRoot) ?? string(row.workspaceRoot);
      model ??= conversation.map(object).map((item) => string(item.model)).find(Boolean);
    } else {
      id = parent;
      title ??= string(row.name) ?? string(row.summary);
      cwd = string(row.workspace_path) ?? string(row.workspacePath) ?? string(row.workspace) ?? cwd ??
        string(row.working_directory) ?? string(row.workingDirectory) ?? string(row.project_path) ?? string(row.projectPath);
    }
    let lastMessageAt: number | undefined;
    if (logPath && (agent === "cline" || agent === "rovo")) {
      try {
        const dialog = await historyDocument(logPath, agent, signal);
        const visible: AgentSessionHistoryMessage[] = [];
        for (const item of dialog.items) addMessage(visible, item.role, item.text);
        if (visible.length) messages = visible;
        if (agent === "cline") model ??= dialog.model;
        lastMessageAt = dialog.latest;
      } catch {
        signal.throwIfAborted();
        // A writer may still be finishing the document. Keep the metadata.
        cursor.skippedRecords.push({ byteOffset: 0, approximateBytes: (await lstat(logPath).catch(() => undefined))?.size ?? 0 });
      }
    }
    if (logPath && (agent === "kiro" || agent === "grok")) {
      const transcript = await readPairedTranscript(logPath, signal, agent, cursor);
      if (transcript.length) messages = transcript;
    }
    if (!messages.some((message) => message.role === "user")) addMessage(messages, "user", prompt);
    const modified = new Date(string(row.last_active_at) ?? string(row.updated_at) ?? string(row.updatedAt) ?? string(row.lastUpdated) ?? "");
    if (lastMessageAt !== undefined && !(modified.getTime() >= lastMessageAt)) modified.setTime(lastMessageAt);
    const record = sessionRecord(agent, root, path, id, Number.isNaN(modified.getTime()) ? stat.mtime : modified, {
      cwd, model, title, prompt, branch, messages,
      createdAt: string(row.created_at) ?? string(row.createdAt) ?? string(row.started_at) ?? string(row.startTime) ?? stat.birthtime.toISOString(),
    });
    if (logPath) record.logPath = logPath;
    return record;
  } finally {
    await file.close();
  }
}

async function readEntry(
  path: string,
  agent: HistoryAgent,
  root: string,
  signal: AbortSignal,
  sources: CodexHistorySources,
  cursor: Cursor,
  parentId?: string,
): Promise<HistoryRecord | undefined> {
  const { file, info: stat } = await openTranscript(path);
  // Codex creates an empty file before it knows the fork header. Scope the
  // grace period to recent native rollouts in this home, including cache hits.
  function pendingHeader() {
    if (agent === "codex" && !cursor.codexBase && physicalThread(path))
      cursor.codexBase = { root, pendingUntil: stat.mtimeMs + 10 * 60 * 1000 };
    return undefined;
  }
  try {
    if (!stat.size) return pendingHeader();
    const stream = transcriptStream(file, path, stat.size, signal);
    const lines = agent === "codex" ? codexIndexLines(stream, signal) : snapshotLines(stream, cursor, signal);
    let id: string | undefined;
    let cwd: string | undefined;
    let model: string | undefined;
    let title: string | undefined;
    let branch: string | undefined;
    let prompt: string | undefined;
    let createdAt: string | undefined;
    let lastTurnId: string | undefined;
    let hasBase = false;
    let openingAt: number | undefined;
    let paginated = false;
    const messages: AgentSessionHistoryMessage[] = [];
    const codexEvents = new CodexTextLog<AgentSessionHistoryMessage>();
    const claudeModel = agent === "claude" ? new ClaudeReplyModel(!!parentId) : undefined;
    const cursorTurn = new CodexTurnCursor();
    const codexItemPositions = new Map<string, number>();
    const codexMessage = (role:unknown, text:string | undefined, event:boolean, turnId = cursorTurn.current) => {
      if (role === "user" && isCodexInterruptNotice(text)) return;
      const value = historyMessage(role, text);
      if (value) codexEvents.append(value, value.role, value.text, turnId, event);
    };
    try {
      for await (const line of lines) {
        signal.throwIfAborted();
        let row: Json;
        try {
          row = object(JSON.parse(line));
        } catch {
          continue;
        }
        if (agent === "antigravity") {
          const step = antigravityStep(row);
          if (!step) continue;
          if (step.role === "user" && openingAt === undefined) openingAt = step.at;
          if (step.role === "assistant") model = string(row.model) ?? model;
          messages.push({role:step.role,text:step.text});
          continue;
        }
        const payload = object(row.payload);
        const message = object(row.message);
        createdAt ??= string(row.timestamp) ?? string(row.createdAt);
        if (agent === "codex") {
          if (row.type === "session_meta" && !id) {
            // A just-created or internal fork can reference a parent before
            // it has a discoverable session of its own.
            const base = string(object(payload.history_base).thread_id);
            if (base) cursor.codexBase = { root, id: base.toLowerCase() };
            id ??= string(payload.id);
            paginated = payload.history_mode === "paginated";
            if (id && paginated) physicalThread(path, id);
            hasBase = payload.history_base != null;
            cwd ??= string(payload.cwd);
            branch ??= string(object(payload.git).branch);
            createdAt = string(payload.timestamp) ?? createdAt;
            title = string(payload.title) ?? string(payload.thread_name) ?? string(payload.threadName);
            const source = object(payload.source);
            const threadSource = string(payload.thread_source ?? payload.threadSource)?.toLowerCase();
            const subagent = source.subagent !== undefined || payload.source === "subagent" || threadSource === "subagent";
            if (threadSource !== "user") {
              if (threadSource === "guardian_review" || threadSource === "memory_consolidation" ||
                source.internal !== undefined || payload.source === "internal") return;
              if (subagent) {
                parentId ??= string(object(object(source.subagent).thread_spawn).parent_thread_id) ??
                  string(payload.parent_thread_id);
                if (!parentId) return;
              }
            }
          }
          const next = cursorTurn.observe(row.type, payload);
          if (next) lastTurnId = next;
          const owner = string(payload.turn_id) ?? cursorTurn.current;
          if (owner === cursorTurn.current &&
              (row.type === "turn_context" || (row.type === "event_msg" && payload.type === "token_count")))
            model = string(payload.model) ?? model;
          if (row.type === "event_msg") {
            if (paginated && payload.type === "item_completed") {
              const item = object(payload.item);
              const role = ["UserMessage", "userMessage", "user_message"].includes(String(item.type)) ? "user"
                : ["AgentMessage", "agentMessage", "agent_message"].includes(String(item.type)) ? "assistant" : undefined;
              if (role) {
                const value = historyMessage(role, string(item.text) ?? contentText(item.content) ??
                  (role === "user" ? codexImageLabel(item.content) : undefined));
                if (value) {
                  // Item IDs are scoped to a turn. Replace duplicate deliveries
                  // in place so a replay cannot become the conversation preview.
                  const key = string(item.id) && JSON.stringify([owner, item.id]);
                  const position = key ? codexItemPositions.get(key) : undefined;
                  if (position !== undefined) messages[position] = value;
                  else {
                    if (key) codexItemPositions.set(key, messages.length);
                    messages.push(value);
                  }
                }
              }
            }
            if (paginated) continue;
            if (payload.type === "user_message") codexMessage("user",string(payload.message),true,string(payload.turn_id));
            if (payload.type === "agent_message") codexMessage("assistant",string(payload.message),true,string(payload.turn_id));
          }
          if (!paginated && row.type === "response_item" && payload.type !== "reasoning") {
            codexMessage(payload.role, contentText(payload.content) ??
              (payload.role === "user" ? codexImageLabel(payload.content) : undefined), false);
          }
        } else if (agent === "copilot") {
          const data = object(row.data);
          if (row.type === "session.start") {
            id ??= string(data.sessionId) ?? (basename(path) === "events.jsonl" ? basename(dirname(path)) : basename(path,".jsonl"));
            const context = object(data.context);
            cwd ??= string(context.cwd) ?? string(context.gitRoot);
            branch ??= string(context.branch);
          }
          if (row.type === "session.model_change") model = string(data.newModel) ?? model;
          if (row.type === "session.shutdown") model = string(data.currentModel) ?? model;
          if (row.type === "user.message") addMessage(messages, "user", contentText(data.content ?? data.transformedContent));
          if (row.type === "assistant.message") addMessage(messages, "assistant", contentText(data.content));
        } else if (agent === "claude" || agent === "codebuddy" || agent === "qoder") {
          id ??= string(row.sessionId);
          cwd ??= string(row.cwd);
          branch ??= string(row.gitBranch);
          if (claudeModel) {
            claudeModel.observe(row);
            model = claudeModel.current;
          } else {
            model ??= string(message.model);
            if (row.type === "runtime-config") model ??= string(row.model);
          }
          title ??= string(row.customTitle);
          if (row.type === "ai-title") title ??= string(row.aiTitle);
          if (row.type === "summary") title ??= string(row.summary);
          if (row.type === "workspace-directories" && Array.isArray(row.directories))
            cwd ??= string(row.directories[0]);
          if (!row.isMeta && (!row.isSidechain || parentId))
            addMessage(messages, row.type, contentText(message.content));
          if (parentId) id = basename(path, ".jsonl");
        } else if (agent === "muse" || agent === "kimi" || agent === "cursor") {
          const params = object(row.params);
          const data = object(params.message ?? params);
          if (!id) {
            const fileId = basename(path, ".jsonl");
            const cursorId = agent === "cursor" ? /[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.exec(fileId)?.[0] : undefined;
            id = string(row.sessionId) ?? string(row.session_id) ?? string(params.sessionId)
              ?? (agent === "muse" ? basename(dirname(path)) : cursorId ?? fileId);
          }
          cwd ??= string(row.cwd) ?? string(params.cwd) ?? string(row.workspaceRoot);
          model ??= string(row.model);
          title ??= string(row.title);
          const author = object(row.author);
          addMessage(messages, row.role ?? message.role ?? data.role ?? author.role ?? row.type,
            contentText(row.content ?? message.content ?? data.content ?? row.text));
        } else {
          if (row.type === "session" || (agent === "droid" && row.type === "session_start")) {
            id ??= string(row.id);
            cwd ??= string(row.cwd) ?? string(row.workingDirectory);
          }
          if (agent === "droid") {
            if (row.type === "session_start") title ??= string(row.title);
            id ??= string(row.session_id) ?? string(row.sessionId);
          }
          if (row.type === "session_info") title = string(row.name) ?? (agent === "pi" ? undefined : title);
          if (row.type === "model_change") model = string(row.modelId) ?? string(row.model) ?? model;
          if (row.type === "message") {
            const role = agent === "droid" ? row.role ?? message.role : message.role;
            if (role === "assistant") model = string(message.model) ?? model;
            const flat = agent === "droid" ? string(row.text) : undefined;
            addMessage(messages, role, flat ?? contentText(message.content));
          }
          if (row.type === "session_start") prompt ??= string(row.prompt);
        }
      }
    } finally {
      stream.destroy();
    }
    if (agent === "antigravity") {
      if (!messages.length) return;
      const at = openingAt !== undefined && Number.isFinite(openingAt) ? openingAt : undefined;
      const nativeId = relative(join(root,"brain"), path).split(sep)[0]!;
      return {
        ...sessionRecord(agent, root, path, nativeId, stat.mtime, {
          messages, model, createdAt:at !== undefined ? new Date(at).toISOString() : undefined,
        }),
        ...(at !== undefined && { antigravityOpeningAt:at }),
      };
    }
    if (!id) return pendingHeader();
    if (hasBase) {
      const history = await readCodexTranscript(path, id, signal, sources);
      if (!history.ancestors.length) throw new Error("Codex history changed. Refresh history.");
      const inherited: AgentSessionHistoryMessage[] = [];
      for (const turn of history.turns.values())
        for (const message of turn)
          if (message.content) addMessage(inherited, message.role, message.content);
      return {
        ...sessionRecord(agent, root, path, id, stat.mtime, {
          cwd, model, branch, title, prompt, messages: inherited, parentId,
          lastTurnId: history.lastTurnId ?? lastTurnId, createdAt: createdAt ?? stat.birthtime.toISOString(),
        }),
        codexAncestors: history.ancestors,
      };
    }
    const effective = agent === "codex" && !paginated ? codexEvents.items : messages;
    if (!effective.length) addMessage(effective, "user", prompt);
    return sessionRecord(agent, root, path, id, stat.mtime, {
      cwd, model, branch, title, prompt, messages: effective, parentId, lastTurnId,
      createdAt: createdAt ?? stat.birthtime.toISOString(),
    });
  } finally {
    await file.close();
  }
}

async function codexTitles(root: string, signal: AbortSignal, cursor: Cursor) {
  const titles = new Map<string, string>();
  const opened = await openTranscript(join(root, "session_index.jsonl")).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return;
    throw error;
  });
  if (!opened) return titles;
  const { file } = opened;
  try {
    const stream = file.createReadStream({ autoClose: false, signal });
    const lines = snapshotLines(stream, cursor, signal);
    try {
      for await (const line of lines) {
        signal.throwIfAborted();
        let row: Json;
        try { row = object(JSON.parse(line)); } catch { continue; }
        const id = string(row.id);
        const title = clipHistoryText(historyDisplayText(string(row.thread_name)), 160);
        if (id && title) titles.set(id, title);
      }
    } finally {
      stream.destroy();
    }
    return titles;
  } finally {
    await file.close();
  }
}

const indexedTitles = new WeakMap<HistoryRecord, HistoryRecord>();

function withIndexTitle(record: HistoryRecord, title: string | undefined) {
  if (!title || title === record.entry.title) return record;
  const previous = indexedTitles.get(record);
  if (previous?.entry.title === title) return previous;
  const corrected = { ...record, entry: { ...record.entry, title } };
  indexedTitles.set(record, corrected);
  return corrected;
}

async function* transcripts(
  root: string, signal: AbortSignal, extension: string, codexTwins: Set<string> | undefined, onError: () => void, flat = false,
): AsyncGenerator<string> {
  signal.throwIfAborted();
  const entries = await readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT" && error.code !== "ENOTDIR") onError();
    return [];
  });
  // Codex uses lexically sortable dates for its folders and rollout names.
  if (codexTwins) entries.sort((a, b) => b.name.localeCompare(a.name));
  const names = codexTwins ? new Set(entries.map(entry => entry.name)) : undefined;
  for (const entry of entries) {
    signal.throwIfAborted();
    const path = join(root, entry.name);
    if (!flat && entry.isDirectory()) yield* transcripts(path, signal, extension, codexTwins, onError);
    if (!entry.isFile()) continue;
    if (names?.has(entry.name + ".zst")) codexTwins?.add(path);
    if (entry.name.endsWith(extension) ||
        (names && entry.name.endsWith(".jsonl.zst") && !names.has(entry.name.slice(0, -4)))) yield path;
  }
}

export const historyAgents = [
  "antigravity", "claude", "cline", "codebuddy", "codex", "copilot", "cursor", "devin", "droid",
  "gemini", "grok", "hermes", "jcode", "kimi", "kiro", "muse", "omp", "openclaw", "opencode",
  "pi", "prime-agent", "qoder", "rovo", "zcode",
] as const satisfies readonly HistoryAgent[];

type CodexBase = { root: string; id: string } | { root: string; pendingUntil: number };
export interface HistoryFileSnapshot {
  fingerprint: string;
  records: HistoryRecord[];
  codexBase?: CodexBase;
}
export interface HistoryFileCache {
  read(path: string): HistoryFileSnapshot | undefined;
  write(path: string, fingerprint: string, records: HistoryRecord[], codexBase?: CodexBase): void;
  prune(paths: Set<string>, agents: ReadonlySet<string>): void;
}

export function historyCompanion(agent: string, path: string) {
  switch (agent) {
    case "grok": return join(dirname(path), "chat_history.jsonl");
    case "kiro": return path + "l";
    case "cline": return path.slice(0, -5) + ".messages.json";
    case "rovo": return join(dirname(path), "session_context.json");
    case "hermes": case "opencode": case "zcode": return path + "-wal";
  }
}

export async function historyFingerprint(path: string, companion?: string, indexVersion?: string) {
  const info = await lstat(path);
  if (!info.isFile()) return;
  const sibling = companion ? await lstat(companion).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  }) : undefined;
  const version = sibling?.isFile() ? transcriptVersion(sibling) : "";
  return { fingerprint: transcriptVersion(info) + "//" + version + (indexVersion ? ":" + indexVersion : ""), paired: !!version };
}

export async function scanSessionHistory(
  signal: AbortSignal,
  home = process.env.YOMNI_AGENT_HISTORY_HOME && isAbsolute(process.env.YOMNI_AGENT_HISTORY_HOME)
    ? process.env.YOMNI_AGENT_HISTORY_HOME : homedir(),
  env = process.env,
  agents: ReadonlySet<string> = new Set(historyAgents),
  cache?: HistoryFileCache,
  onRecords?: (records: readonly HistoryRecord[]) => void,
  claudeProjects?: readonly string[],
): Promise<{ records: HistoryRecord[]; partial: boolean }> {
  const configured = (value: string | undefined, fallback: string) =>
    value && isAbsolute(value) ? resolve(value) : join(home, fallback);
  const codexHome = configured(env.CODEX_HOME, ".codex");
  const claudeHome = configured(env.CLAUDE_CONFIG_DIR, ".claude");
  const piHome = configured(env.PI_CODING_AGENT_DIR, ".pi/agent");
  const copilotHome = configured(env.COPILOT_HOME, ".copilot");
  const ompHome = configured(env.OMP_CODING_AGENT_DIR, ".omp/agent");
  const openclawHome = configured(env.OPENCLAW_STATE_DIR, ".openclaw");
  const sources = [
    ["codex", [codexHome, join(home, ".codex")], ["sessions", "archived_sessions"]],
    ["claude", [claudeHome, join(home, ".claude")], ["projects"]],
    ["pi", [piHome, join(home, ".pi", "agent")], ["sessions"]],
    ["codebuddy", [join(home, ".codebuddy")], ["projects"]],
    ["qoder", [join(home, ".qoder")], ["projects"]],
    ["copilot", [copilotHome, join(home, ".copilot")], ["session-state"]],
    ["omp", [ompHome], ["sessions"]],
    ["prime-agent", [join(home, ".prime", "agent")], ["sessions"]],
    ["openclaw", [openclawHome, join(home, ".clawdbot")], ["agents"]],
    ["droid", [join(configured(env.FACTORY_HOME_OVERRIDE, ""), ".factory"), join(home, ".factory")], ["sessions", "projects"]],
    ["cursor", [join(home, ".cursor")], ["projects", "chats"]],
    ["kimi", [configured(env.KIMI_CODE_HOME, ".kimi-code")], ["sessions"]],
    ["muse", [configured(env.MUSE_HOME, ".local/share/muse")], ["sessions"]],
  ] as const;
  const entries: HistoryRecord[] = [];
  const pathOrder = new Map<string, number>();
  const codexTwins = new Set<string>();
  const codexSources = new CodexHistorySources();
  const titlesByRoot = new Map<string, ReadonlyMap<string, string>>();
  const agyPaths = new Map<string,string>();
  let enrichAgy: Awaited<ReturnType<typeof antigravityWorkspaces>> | undefined;
  let partial = false;
  async function capture(path: string, reader: (cursor: Cursor, logPath?: string) => Promise<HistoryRecord[]>, companion?: string,
    directory?: HistoryRecord["scanDirectory"], indexVersion?: string) {
    if (pathOrder.has(path)) return;
    pathOrder.set(path, pathOrder.size);
    try {
      const snapshot = await historyFingerprint(path, companion, indexVersion);
      if (!snapshot) return;
      const { fingerprint, paired } = snapshot;
      const existing = cache?.read(path);
      // A child can stay unchanged while a referenced parent is moved or rewritten.
      const matched = existing?.fingerprint === fingerprint && !existing.records.some(r =>
        r.codexAncestors || r.scanDirectory?.resolved !== directory?.resolved);
      const cursor: Cursor = transcriptCursor();
      const records = matched ? existing.records : await reader(cursor, paired ? companion : undefined);
      if (!matched && directory) for (const record of records) record.scanDirectory = directory;
      if (cursor.skippedRecords.length) {
        partial = true;
        for (const record of records) record.skippedRecords = cursor.skippedRecords;
      }
      if (records.some(record => record.oversizedParts || record.skippedRecords?.length)) partial = true;
      if (!matched && (records.length || !cursor.skippedRecords.length))
        cache?.write(path, fingerprint, records, cursor.codexBase);
      const titled = records.filter(record => record.entry.agent !== "antigravity" ||
        !agyPaths.has(record.id) || agyPaths.get(record.id) === record.path).map((record) => {
        if (record.entry.agent === "antigravity" && agyPaths.has(record.id) && enrichAgy) return enrichAgy(record);
        if (record.entry.agent !== "codex") return record;
        const titled = withIndexTitle(record, titlesByRoot.get(record.root)?.get(record.id));
        return codexTwins.has(path) ? { ...titled, hasCompressedTwin: true as const } : titled;
      });
      entries.push(...titled);
      if (titled.length) onRecords?.(titled);
    } catch (error) {
      signal.throwIfAborted();
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") partial = true;
    }
  }
  async function discover(directory: string, extension: string, visit: (path: string) => Promise<void>, codex = false, flat = false) {
    try {
      let paths: string[] = [];
      for await (const path of transcripts(directory, signal, extension, codex ? codexTwins : undefined, () => { partial = true; }, flat)) {
        paths.push(path);
        if (paths.length < 4) continue;
        await Promise.all(paths.map(visit));
        paths = [];
      }
      await Promise.all(paths.map(visit));
    } catch {
      signal.throwIfAborted();
      partial = true;
    }
  }
  const directories = sources.flatMap(([agent, roots, kinds]) =>
    agent === "claude" && claudeProjects
      ? claudeProjects.map(directory => ({ agent, root: dirname(directory), directory }))
      : [...new Set(roots)].flatMap((root) =>
      kinds.map((kind) => ({ agent, root, directory: join(root, kind) })),
    ),
  );
  // Keep the first spelling (the configured home) for launch and indexing.
  // Sharing files doesn't imply that two CLI accounts are interchangeable.
  const visited = new Set<string>();
  for (const { agent, root, directory } of directories) {
    if (!agents.has(agent)) continue;
    signal.throwIfAborted();
    let resolved;
    try {
      resolved = await realpath(directory);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") partial = true;
      continue;
    }
    const identity = agent + "\0" + (process.platform === "win32" ? resolved.toLowerCase() : resolved);
    if (visited.has(identity)) continue;
    visited.add(identity);
    const scanDirectory = { path: directory, resolved };
    if (agent === "codex" && !titlesByRoot.has(root)) {
      const cursor = transcriptCursor();
      const titles = await codexTitles(root, signal, cursor).catch(() => {
        signal.throwIfAborted();
        return new Map<string, string>();
      });
      if (cursor.skippedRecords.length) partial = true;
      titlesByRoot.set(root, titles);
    }
    const managed = new Set<string>();
    if (agent === "kimi") {
      const index = await kimiIndex(root, signal);
      if (index.partial) partial = true;
      await discover(directory, ".json", async path => {
        const folder = dirname(path);
        if (basename(path) !== "state.json" || !basename(folder).startsWith("session_")) return;
        // State is authoritative even while being written. Never publish
        // an individual child wire as a separate recoverable conversation.
        managed.add(folder);
        const state = await kimiState(path, signal).catch(() => {
          signal.throwIfAborted();
          return undefined;
        });
        if (!state) { partial = true; return; }
        await capture(path, async (cursor, wire) => {
          const { messages, model } = await kimiMessages(wire, signal, cursor);
          if (transcriptVersion(await lstat(path)) !== state.version)
            throw new Error("Kimi session changed during refresh.");
          const row = sessionRecord(agent, root, path, state.id, state.updatedAt, {
            cwd: index.workspaces.get(state.id), title: state.title,
            prompt: state.prompt, createdAt: state.createdAt, messages, model,
          });
          row.kimiFiles = { wire: state.wire, index: index.path };
          if (wire) row.logPath = wire;
          return [row];
        }, state.wire, scanDirectory, index.version);
      });
    }
    await discover(directory, ".jsonl", async (path) => {
      if (agent === "copilot" && basename(path) !== "events.jsonl" && dirname(path) !== directory) return;
      if (agent === "openclaw" && basename(dirname(path)) !== "sessions") return;
      if ((agent === "pi" || agent === "omp") && path.split(sep).includes("subagent-artifacts")) return;
      if (agent === "kimi") {
        if (basename(path) !== "wire.jsonl" && basename(path) !== "context.jsonl") return;
        // A v2 agent stream has no independent session ID, even if the
        // parent state file is briefly absent during an atomic rewrite.
        if (basename(dirname(dirname(path))) === "agents") return;
        for (let parent = dirname(path); parent !== directory && dirname(parent) !== parent; parent = dirname(parent))
          if (managed.has(parent)) return;
      }
      const parentId = basename(dirname(path)) === "subagents"
        ? basename(dirname(dirname(path))) : undefined;
      await capture(path, async cursor => {
        const record = await readEntry(path, agent, root, signal, codexSources, cursor, parentId);
        return record ? [record] : [];
      }, undefined, scanDirectory);
    }, agent === "codex");
  }
  if (agents.has("antigravity")) {
    const root = join(home, ".gemini", "antigravity-cli");
    const brain = join(root, "brain");
    await discover(brain, ".jsonl", async path => {
      const parts = relative(brain, path).split(sep);
      const [id, generated, logs, file] = parts;
      if (parts.length !== 4 || !id || !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,127}$/.test(id) ||
          generated !== ".system_generated" || logs !== "logs") return;
      if (file === "transcript_full.jsonl" || (file === "transcript.jsonl" && !agyPaths.has(id)))
        agyPaths.set(id,path);
    });
    if (agyPaths.size) enrichAgy = await antigravityWorkspaces(root,signal);
    for (const path of agyPaths.values()) {
      signal.throwIfAborted();
      await capture(path, async cursor => {
        const record = await readEntry(path,"antigravity",root,signal,codexSources,cursor);
        return record ? [record] : [];
      });
    }
  }
  const metadata: readonly (readonly [JsonAgent, string, (path: string) => boolean])[] = [
    ["jcode", join(configured(env.JCODE_HOME, ".jcode"), "sessions"), (path) => basename(path).startsWith("session_")],
    ["kiro", join(configured(env.KIRO_HOME, ".kiro"), "sessions", "cli"), (path) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.json$/i.test(basename(path))],
    ["cline", env.CLINE_SESSION_DATA_DIR && isAbsolute(env.CLINE_SESSION_DATA_DIR)
      ? resolve(env.CLINE_SESSION_DATA_DIR) : join(clineHome(env, home), "data", "sessions"),
      (path) => basename(path, ".json") === basename(dirname(path))],
    ["rovo", join(home, ".rovodev", "sessions"), (path) => basename(path) === "metadata.json"],
    ["grok", join(configured(env.GROK_HOME, ".grok"), "sessions"), (path) => basename(path) === "summary.json"],
    ["gemini", join(configured(env.GEMINI_CLI_HOME, ".gemini"), "tmp"), (path) => basename(dirname(path)) === "chats"],
    ["antigravity", join(home, ".gemini", "antigravity-cli"), (path) => /session|transcript|conversation/.test(basename(path))],
    ...["transcripts", "agent_logs"].map((folder) => [
      "devin",
      join(configured(env.DEVIN_HOME, process.platform === "win32"
        ? "AppData/Roaming/devin/cli" : ".local/share/devin/cli"), folder),
      () => true,
    ] as const),
  ];
  for (const [agent, directory, accepts] of metadata) {
    if (!agents.has(agent)) continue;
    await discover(directory, ".json", async (path) => {
      if (!accepts(path)) return;
      await capture(path, async (cursor, logPath) => {
        const record = await readMetadata(path, agent, directory, signal, cursor, logPath);
        return record ? [record] : [];
      }, historyCompanion(agent, path));
    }, false, agent === "kiro");
  }
  const databases = [
    ["opencode", join(configured(env.XDG_DATA_HOME, ".local/share"), "opencode", "opencode.db")],
    ["hermes", () => join(hermesHome(env, home), "state.db")],
    ["zcode", join(configured(env.ZCODE_HOME, ".zcode"), "cli", "db", "db.sqlite")],
  ] as const;
  for (const [agent, source] of databases) {
    if (!agents.has(agent)) continue;
    let path;
    try {
      path = typeof source === "function" ? source() : source;
    } catch {
      partial = true;
      continue;
    }
    await capture(path, async () => {
      const { readHistoryDatabase } = await import("./session-history-database");
      return readHistoryDatabase(agent, path, signal);
    }, historyCompanion(agent, path));
  }
  // A failed directory read could hide existing entries temporarily.
  if (!partial) cache?.prune(new Set(pathOrder.keys()), agents);
  // A revert writes a new physical segment for the same logical thread.
  // Recompression of the older segment can advance its mtime past the live one.
  const superseded = new Set<string>();
  for (const record of entries)
    for (const id of record.codexAncestors ?? []) superseded.add(record.entry.key + ":" + id);
  const visible = superseded.size ? entries.filter(record => record.entry.agent !== "codex" ||
    !superseded.has(record.entry.key + ":" + physicalThread(record.path))) : entries;
  visible.sort((a, b) =>
    b.entry.updatedAt.localeCompare(a.entry.updatedAt) || pathOrder.get(a.path)! - pathOrder.get(b.path)!);
  return { records: visible, partial };
}

export async function listSessionHistory(
  signal: AbortSignal,
  home = homedir(),
  env = process.env,
): Promise<AgentSessionHistoryEntry[]> {
  const { records } = await scanSessionHistory(signal, home, env);
  const entries = new Map<string, AgentSessionHistoryEntry>();
  for (const record of records) {
    if (!record.parentId && !entries.has(record.entry.key)) entries.set(record.entry.key, record.entry);
  }
  return [...entries.values()];
}
