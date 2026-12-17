import { openTranscript } from "../transcript-range";
import { externalToolCallIdentity, type ChatMessage } from "@yomni/contracts";
import { recordedCommand } from "./codex-command-presentation";
import { codexTool } from "./tool-events";
import { CodexCollaboration, combineCollabCall, rolloutCollaboration } from "./codex-collaboration";
import { CodexTextLog } from "./codex-text-log";
import { codexUserMedia } from "./codex-user-content";
import { CodexTurnCursor, uniqueCodexTurns } from "./codex-turn-identity";
import { codexRolloutPath, isCodexInterruptNotice } from "../codex-rollout";
import { CodexHistorySources, codexRows, physicalThread, type RolloutSource } from "../codex-lineage";

type Json = Record<string, any>;
export type CodexHistoryTurn = { id: string; status: string; items: Json[]; startedAt?: number; durationMs?: number };

function textParts(parts: unknown, separator = "\n") {
  return Array.isArray(parts)
    ? parts.flatMap((part) => typeof part?.text === "string" ? [part.text] : []).join(separator)
    : "";
}

function textMessage(item: Json, createdAt: string, captureImages = false): ChatMessage | undefined {
  const role = item.type === "userMessage" ? "user" : "assistant";
  const text = item.text ?? (typeof item.content === "string" ? item.content :
    textParts(item.content, role === "user" ? "\n" : ""));
  const media = role === "user" ? codexUserMedia(item.content, captureImages) : undefined;
  const content = text || media?.label;
  if (typeof content !== "string" || (!content && !media?.images.length)) return;
  if (role === "user" && /^\s*(<environment_context>|# AGENTS\.md|<permissions instructions>|<local-command-)/.test(content)) return;
  const phase = item.phase === "commentary" || item.phase === "final_answer" ? item.phase : undefined;
  return { id: `codex-${item.id}`, role, content, createdAt, ...(phase ? { phase } : {}),
    ...(media?.images.length ? { images: media.images } : {}) };
}

function itemMessages(item: Json, createdAt: string, collaboration?: CodexCollaboration, captureImages = false): ChatMessage[] {
  if (item.type === "userMessage" || item.type === "agentMessage") {
    const message = textMessage(item, createdAt, captureImages);
    return message ? [message] : [];
  }
  const shown = item.type === "commandExecution" ? recordedCommand(item) : item;
  const tool = codexTool("item/completed", { item: shown }, collaboration);
  if (!tool) return [];
  const id = `codex-${item.id}`;
  const call = externalToolCallIdentity("codex", tool);
  return [
    { id, createdAt, role: "assistant", content: "", toolCalls: [{
      ...call, input: tool.input,
      ...(tool.executionOrigin ? { executionOrigin: tool.executionOrigin } : {}),
      ...(tool.cliActivity ? { cliActivity: tool.cliActivity } : {}),
    }] },
    { id: `${id}-result`, createdAt, role: "tool", content: tool.output ?? "", toolCallId: call.id,
      outcome: item.status === "interrupted" || item.status === "inProgress" ? "cancelled"
        : tool.status === "failed" ? "failed" : "completed",
      ...(tool.commandOutcome ? { commandOutcome: tool.commandOutcome } : {}) },
  ];
}

export function codexTurnMessages(turn: CodexHistoryTurn, saved: readonly ChatMessage[] = [], captureImages = false): ChatMessage[] {
  const createdAt = new Date(turn.startedAt ? turn.startedAt * 1000 : Date.now()).toISOString();
  const collaboration = new CodexCollaboration();
  const messages = turn.items.flatMap((item) => itemMessages(item, createdAt, collaboration, captureImages));
  retainTurnDuration(messages, turn.durationMs);
  if (turn.status === "interrupted") addInterruption(messages, turn.id, createdAt);
  return mergeCodexTools(messages, saved) ?? messages;
}

function retainTurnDuration(messages: ChatMessage[], duration: unknown) {
  if (typeof duration !== "number" || !Number.isFinite(duration) || duration < 0) return;
  let index = messages.length - 1;
  while (index >= 0 && messages[index]!.role !== "assistant") index--;
  if (index >= 0) messages[index] = { ...messages[index]!, turnDurationMs: duration };
}

function addInterruption(messages: ChatMessage[], turnId: string, createdAt: string) {
  // A resumed command may have no UserMessage on disk. Keep its stop
  // with the actual first item, never a previous user turn or a fake prompt.
  const anchor = messages.find((message) => message.role === "user") ?? messages[0];
  if (anchor) messages.push({ id: `codex-interrupted-${turnId}`, role: "assistant", content: "", createdAt,
    runInterruption: { status: "interrupted", startMessageId: anchor.id },
  });
}

function rolloutType(item: Json): string {
  return item.type.replace(/_([a-z])/g, (_: string, letter: string) => letter.toUpperCase())
    .replace(/^[A-Z]/, (letter: string) => letter.toLowerCase());
}

function restoreChanges(current: unknown, saved: unknown) {
  const empty = (value: object) => Array.isArray(value) ? !value.length : !Object.keys(value).length;
  return (current == null || (typeof current === "object" && empty(current))) &&
    saved != null && typeof saved === "object" && !empty(saved);
}

function rolloutItem(item: Json, interrupted: boolean): Json {
  const type = rolloutType(item);
  const status = interrupted && ["in_progress", "inProgress"].includes(item.status) ? "interrupted" : item.status;
  if (type === "commandExecution") {
    const duration = item.duration;
    return { ...item, type, status,
      aggregatedOutput: item.aggregatedOutput ?? item.aggregated_output,
      exitCode: item.exitCode ?? item.exit_code,
      durationMs: item.durationMs ?? (duration && duration.secs * 1000 + Math.floor(duration.nanos / 1e6)),
    };
  }
  if (type === "fileChange" && item.changes && typeof item.changes === "object" && !Array.isArray(item.changes)) {
    const changes = Object.keys(item.changes).sort().flatMap(path => {
      const change = item.changes[path];
      if (!path || typeof change?.type !== "string") return [];
      const movePath = change.move_path ?? change.movePath;
      const diff = change.unified_diff ?? change.unifiedDiff ?? change.diff ?? change.content ?? "";
      return [{ path, kind: { type: change.type, ...(typeof movePath === "string" ? { movePath } : {}) }, diff }];
    });
    return { ...item, type, status, changes };
  }
  return { ...item, type, status };
}

type SavedTurn = {
  events: Map<string, { item: Json; at: number; date: string; terminal: boolean; cancelled: boolean }>;
  started?: boolean;
  ended?: boolean;
  calls: Map<string, { call: Json; output?: unknown; at: number; date: string }>;
  responses: { message: ChatMessage; at: number }[];
  legacyText: { message: ChatMessage; at: number }[];
  interrupted: boolean;
  durationMs?: number;
};

// An exit of -1 alone cannot distinguish a failed process from one killed by
// the user's stop. A background process can also belong to an earlier turn.
function stoppedCommand(item: Json, payload: Json, stoppedAt: number | undefined) {
  const processId = item.process_id ?? item.processId;
  return stoppedAt !== undefined &&
    ["unified_exec_startup", "unifiedExecStartup"].includes(item.source) &&
    typeof processId === "string" && processId.length > 0 &&
    Number.isFinite(payload.started_at_ms) && Number.isFinite(payload.completed_at_ms) &&
    payload.started_at_ms <= stoppedAt && stoppedAt <= payload.completed_at_ms;
}

/** Read full tool history on demand without adding outputs to the sidebar index. */
export async function readCodexHistory(path: string, threadId: string, signal: AbortSignal, captureImages = false) {
  return uniqueCodexTurns((await readCodexTranscript(path, threadId, signal, undefined, captureImages)).turns);
}

export async function readCodexTranscript(
  path: string, threadId: string, signal: AbortSignal, sources = new CodexHistorySources(), captureImages = false,
) {
  signal.throwIfAborted();
  let source: RolloutSource = { path: await codexRolloutPath(path), id: threadId };
  const seen = new Set<string>();
  const segments: { source: RolloutSource; turns: Map<string, ChatMessage[]> }[] = [];
  const latestOwner = new Map<string, string>();
  const messageOwners = new Map<string, RolloutSource>();
  for (;;) {
    signal.throwIfAborted();
    const fileId = physicalThread(source.path) ?? source.id;
    if (seen.has(fileId)) throw new Error("The Codex conversation contains a circular history reference.");
    seen.add(fileId);
    const turns = await readSegment(source, signal, captureImages);
    if (!source.base && !source.end) return { turns, ancestors: [], lastTurnId: source.lastTurnId, identityVerified: !!source.identityVerified };
    for (const [key, messages] of turns) {
      if (!latestOwner.has(key) && messages.some(m => m.role === "user")) latestOwner.set(key, fileId);
      for (const message of messages)
        if (!messageOwners.has(message.id)) messageOwners.set(message.id, source);
    }
    segments.push({ source, turns });
    if (!source.base) break;
    source = await sources.parent(source.path, source.base, signal);
  }
  const ancestors = segments.slice(1).map(segment => segment.source.id);
  const turns = new Map<string, ChatMessage[]>();
  let lastTurnId: string | undefined;
  for (const segment of segments.reverse()) {
    const { source } = segment;
    lastTurnId = source.lastTurnId ?? lastTurnId;
    for (const [id, messages] of segment.turns) {
      if (!messages.length && !source.interrupted?.has(id)) continue;
      const prior = turns.get(id);
      if (prior && !messages.some(m => m.role === "user")) {
        // A fork can close the inherited turn. Its tool evidence remains
        // local to this segment, even when the native turn ID matches.
        const revised = new Map(prior.map(m => [m.id, m]));
        for (const message of messages) revised.set(message.id, message);
        const merged = [...revised.values()];
        if (source.interrupted?.has(id) && !merged.some(m => m.runInterruption))
          addInterruption(merged, id, merged.at(-1)!.createdAt);
        turns.set(id, merged);
        continue;
      }
      if (source.interrupted?.has(id) && messages.length && !messages.some(m => m.runInterruption))
        addInterruption(messages, id, messages.at(-1)!.createdAt);
      // A segment can reuse local message and turn IDs. Keep native keys for
      // the newest occurrence so terminal lookups still find the right turn.
      const key = source.end && latestOwner.has(id) && latestOwner.get(id) !== source.id ? source.id + ":" + id : id;
      // Keep unique IDs intact: the terminal's RPC items use those same IDs
      // to fill in missing outputs without appending another tool call.
      const scoped = (value: string) => messageOwners.get(value) === source
        ? value : "codex-" + source.id + ":" + value;
      turns.set(key, source.end ? messages.map(message => ({
        ...message, id: scoped(message.id),
        ...(message.runInterruption?.startMessageId ? { runInterruption: {
          ...message.runInterruption, startMessageId: scoped(message.runInterruption.startMessageId),
        } } : {}),
      })) : messages);
    }
  }
  return { turns, ancestors, lastTurnId, identityVerified: true };
}

async function readSegment(source: RolloutSource, signal: AbortSignal, captureImages: boolean) {
  const { path } = source;
  const opened = await openTranscript(path).catch((error: NodeJS.ErrnoException) => {
    if (source.end || error.code !== "ENOENT") throw error;
  });
  const result = new Map<string, ChatMessage[]>();
  if (!opened) return result;
  const { file, info: stat } = opened;
  try {
    if (!stat.size) {
      if (source.end) throw new Error("The Codex conversation history is incomplete.");
      return result;
    }
    const turns = new Map<string, SavedTurn>();
    const cursor = new CodexTurnCursor();
    let latestStart = -Infinity;
    let stoppedAt: number | undefined;
    for await (const { row, at } of codexRows(file, source, stat.size, signal)) {
      signal.throwIfAborted();
      const payload = row?.payload;
      if (!payload || typeof payload !== "object") continue;
      if (source.paginated && (
        (row.type === "response_item" && payload.type === "message") ||
        (row.type === "event_msg" && ["agent_message", "user_message"].includes(payload.type))
      )) continue;
      const header = cursor.observe(row.type, payload);
      if (header) source.lastTurnId = header;
      const turnId = cursor.current;
      const key = row.type === "event_msg" && typeof payload.turn_id === "string" ? payload.turn_id : turnId;
      let turn = turns.get(key);
      if (!turn) {
        turn = { events: new Map(), calls: new Map(), responses: [], legacyText: [], interrupted: false };
        turns.set(key, turn);
      }
      const date = typeof row.timestamp === "string" ? row.timestamp : stat.mtime.toISOString();
      if (row.type === "event_msg") {
        const time = typeof row.timestamp === "string" ? Date.parse(row.timestamp) : NaN;
        if (payload.type === "task_started" && key && key === turnId && payload.turn_id === key &&
            !turn.started && !turn.ended) {
          stoppedAt = undefined;
          if (Number.isFinite(time) && time > latestStart) {
            turn.started = true;
            latestStart = time;
          }
        }
        if (payload.type === "turn_aborted" || payload.type === "task_complete") {
          const interrupted = payload.type === "turn_aborted";
          if (!turn.ended) {
            turn.ended = true;
            turn.interrupted = interrupted;
            // A background command may belong to an older turn, but only
            // stopping the foreground turn can establish the stop window.
            if (interrupted && payload.reason === "interrupted" && turn.started &&
                key === turnId && payload.turn_id === key && Number.isFinite(time) && time >= latestStart)
              stoppedAt = time;
          }
          if (turn.interrupted === interrupted && turn.durationMs === undefined &&
              Number.isFinite(payload.duration_ms) && payload.duration_ms >= 0)
            turn.durationMs = payload.duration_ms;
        }
      }
      if (row.type === "event_msg" && ["agent_message", "user_message"].includes(payload.type)) {
        const message = textMessage({ type: payload.type === "user_message" ? "userMessage" : "agentMessage",
          text: payload.message, id: `line-${at}`, phase: payload.phase }, date);
        if (message && !(message.role === "user" && isCodexInterruptNotice(message.content)))
          turn.legacyText.push({ message, at });
      }
      if (row.type === "event_msg" && ["item_started", "item_completed"].includes(payload.type)) {
        const raw = payload.item;
        if (typeof raw?.type !== "string" || typeof raw.id !== "string") continue;
        const item = rolloutType(raw) === "collabAgentToolCall" ? rolloutCollaboration(raw) : raw;
        const existing = turn.events.get(item.id);
        if (existing?.terminal && ["inProgress", "in_progress"].includes(item.status)) continue;
        if (!existing || payload.type === "item_completed") {
          const prior = existing?.item;
          const inherit = prior && rolloutType(prior) === "fileChange" && rolloutType(item) === "fileChange" &&
            restoreChanges(item.changes, prior.changes);
          const terminal = payload.type === "item_completed" &&
            ["completed", "failed", "declined", "interrupted"].includes(item.status);
          const cancelled = terminal && rolloutType(item) === "commandExecution" &&
            item.status === "failed" && (item.exit_code ?? item.exitCode) === -1 &&
            (existing?.terminal ? existing.cancelled :
              !!turn.started && payload.turn_id === key && stoppedCommand(item, payload, stoppedAt));
          turn.events.set(item.id, {
            item: prior && rolloutType(item) === "collabAgentToolCall" && rolloutType(prior) === "collabAgentToolCall"
              ? combineCollabCall(prior,item) : inherit ? { ...item, changes: prior.changes } : item,
            at: existing?.at ?? at, date,
            terminal: !!existing?.terminal || terminal, cancelled,
          });
        }
      }
      if (row.type === "response_item" && payload.type === "message" && ["user", "assistant"].includes(payload.role)) {
        const message = textMessage({ ...payload, id: payload.id ?? `line-${at}`,
          type: payload.role === "user" ? "userMessage" : "agentMessage" }, date, captureImages);
        if (message && !(message.role === "user" && isCodexInterruptNotice(message.content)))
          turn.responses.push({ message, at });
      }
      if (row.type === "response_item" && typeof payload.call_id === "string") {
        if (["function_call", "custom_tool_call"].includes(payload.type) && typeof payload.name === "string")
          turn.calls.set(payload.call_id, { call: payload, at, date });
        if (["function_call_output", "custom_tool_call_output"].includes(payload.type)) {
          const call = turn.calls.get(payload.call_id);
          if (call) call.output = payload.output;
        }
      }
    }
    const collaboration = new CodexCollaboration();
    for (const [id, turn] of turns) {
      const roles = new Set(turn.responses.map(({ message }) => message.role));
      const texts = new CodexTextLog<{ message:ChatMessage; at:number }>();
      const eventKinds = new Set([...turn.events.values()].map(({ item }) => item.type.toLowerCase()));
      const legacy = new Set(turn.legacyText);
      for (const entry of [...turn.responses, ...turn.legacyText].sort((a,b) => a.at - b.at)) {
        const { message } = entry;
        const eventKind = message.role === "assistant" ? "agentmessage" : "usermessage";
        if (legacy.has(entry) && eventKinds.has(eventKind)) continue;
        texts.append(entry, message.role, message.content, id, legacy.has(entry));
      }
      const timeline = texts.items.map(({ message, at }) => ({ messages: [message], at }));
      const nativeKinds = new Set<string>();
      const collaborationCalls = new Set<string>();
      for (const { item, at, date, cancelled } of turn.events.values()) {
        const normalized = rolloutItem(item, turn.interrupted);
        if (cancelled) {
          normalized.status = "interrupted";
          normalized.aggregatedOutput = "";
          delete normalized.exitCode;
          delete normalized.durationMs;
        }
        if ((normalized.type === "agentMessage" && roles.has("assistant")) ||
            (normalized.type === "userMessage" && roles.has("user"))) continue;
        const messages = itemMessages(normalized, date, collaboration, captureImages);
        if (normalized.type === "collabAgentToolCall" && messages.length) collaborationCalls.add(normalized.id);
        if (messages[0]?.toolCalls?.length) nativeKinds.add(normalized.type);
        timeline.push({ messages, at });
      }
      for (const [callId, { call, output, at, date }] of turn.calls) {
        if (collaborationCalls.has(callId)) continue;
        const messages = legacyTool(callId, call, output, date, nativeKinds, turn.interrupted);
        if (messages.length) timeline.push({ messages, at });
      }
      const messages = timeline.sort((left, right) => left.at - right.at).flatMap((entry) => entry.messages);
      retainTurnDuration(messages, turn.durationMs);
      if (turn.interrupted) {
        (source.interrupted ??= new Set()).add(id);
        // A fork can supply just the closing command. Wait for the parent
        // segment before choosing an anchor for that turn.
        if (messages.length && (!source.base || messages.some(m => m.role === "user")))
          addInterruption(messages, id, messages.at(-1)!.createdAt);
      }
      result.set(id, messages);
    }
    return result;
  } finally {
    await file.close();
  }
}

function legacyTool(id: string, call: Json, output: unknown, date: string, nativeKinds: Set<string>, interrupted: boolean) {
  let input = call.arguments ?? call.input;
  if (typeof input === "string") {
    try { input = JSON.parse(input); } catch { /* A custom tool can have plain-text input. */ }
  }
  const text = typeof output === "string" ? output : textParts(Array.isArray(output) ? output : (output as Json)?.content);
  const status = output === undefined && interrupted ? "interrupted" : "completed";
  const item = { id, status, aggregatedOutput: text };
  if (call.name === "view_image") return nativeKinds.has("imageView") ? [] :
    itemMessages({ ...item, type: "imageView", path: input?.path, aggregatedOutput: text || undefined }, date);
  if (["exec_command", "shell_command", "shell"].includes(call.name)) return nativeKinds.has("commandExecution") ? [] :
    itemMessages({ ...item, type: "commandExecution", command: input?.cmd ?? input?.command, cwd: input?.workdir,
      exitCode: Number(text.match(/Process exited with code (-?\d+)/)?.[1]),
    }, date);
  if (call.name === "apply_patch" && nativeKinds.has("fileChange")) return [];
  if (nativeKinds.has("mcpToolCall") || nativeKinds.has("dynamicToolCall") || call.name === "exec") return [];
  return itemMessages({ ...item, type: "dynamicToolCall", tool: call.name, arguments: input }, date);
}

function isText(message: ChatMessage) {
  return message.role !== "tool" && !message.toolCalls?.length && !message.runInterruption;
}

/** Keep the original message IDs and add structured rows at matching text boundaries. */
export function mergeCodexTools(existing: readonly ChatMessage[], saved: readonly ChatMessage[]): ChatMessage[] | undefined {
  const savedById = new Map(saved.map((message) => [message.id, message]));
  const anchors = existing.filter(isText);
  const source = saved.filter(isText);
  const matchingText = anchors.length === source.length && anchors.every((message, index) =>
    message.role === source[index]?.role && message.content.trim() === source[index]?.content.trim());
  let filled = false;
  existing = existing.map((message) => {
    const previous = savedById.get(message.id);
    if (!previous) return message;
    const duration = message.turnDurationMs === undefined ? previous.turnDurationMs : undefined;
    const savedCalls = new Map(previous.toolCalls?.map(call => [call.id, call]));
    let changed = false;
    const calls = message.toolCalls?.map(call => {
      const prior = savedCalls.get(call.id);
      if (!prior) return call;
      const activity = !call.cliActivity && prior.cliActivity &&
        (prior.cliActivity.kind !== "file-read" || (matchingText && prior.name === call.name &&
          (prior.input as Json | undefined)?.command === (call.input as Json | undefined)?.command &&
          (prior.input as Json | undefined)?.cwd === (call.input as Json | undefined)?.cwd))
        ? prior.cliActivity : undefined;
      const changes = (prior.input as Json | undefined)?.changes;
      const restore = matchingText && call.name === "cli.fileChange" && prior.name === call.name &&
        restoreChanges((call.input as Json | undefined)?.changes, changes);
      if (!activity && !restore) return call;
      changed = true;
      return {
        ...call,
        ...(activity ? { cliActivity: activity } : {}),
        ...(restore ? { input: { ...(call.input as Json), changes } } : {}),
      };
    });
    if (duration !== undefined || changed) {
      filled = true;
      return {
        ...message,
        ...(duration === undefined ? {} : { turnDurationMs: duration }),
        ...(changed && calls ? { toolCalls: calls } : {}),
      };
    }
    if (message.role !== "tool" || previous.role !== "tool" || message.outcome === "cancelled") return message;
    // App Server can repeat the synthetic -1 without the timeline evidence
    // available in the rollout. Never override a distinct command or real exit.
    if (matchingText && message.toolCallId && message.toolCallId === previous.toolCallId &&
        message.outcome === "failed" && message.commandOutcome?.exitCode === -1 &&
        previous.outcome === "cancelled" && !previous.commandOutcome && !previous.content) {
      const { commandOutcome: _, ...rest } = message;
      filled = true;
      return { ...rest, outcome: "cancelled" as const, content: "" };
    }
    const output = !message.content && previous.content;
    const outcome = !message.commandOutcome && previous.commandOutcome;
    if (!output && !outcome) return message;
    filled = true;
    return { ...message, ...(output ? { content: output } : {}), ...(outcome ? { commandOutcome: outcome } : {}) };
  });
  if (!matchingText) return filled ? [...existing] : undefined;

  const durations = new Map(anchors.flatMap((message, index) => {
    const duration = source[index]?.turnDurationMs;
    return duration !== undefined && message.turnDurationMs === undefined ? [[message.id, duration] as const] : [];
  }));
  if (durations.size) {
    filled = true;
    existing = existing.map((message) => durations.has(message.id)
      ? { ...message, turnDurationMs: durations.get(message.id)! }
      : message);
  }

  const existingById = new Map(existing.map((message) => [message.id, message]));
  const sourceIds = new Set(saved.map(({ id }) => id));
  const additions = saved.some((message) => !isText(message) && !existingById.has(message.id));
  if (!additions) return filled ? [...existing] : undefined;
  const result: ChatMessage[] = [];
  let cursor = 0;
  for (const message of existing) {
    if (!isText(message)) {
      if (!sourceIds.has(message.id)) result.push(message);
      continue;
    }
    while (cursor < saved.length && !isText(saved[cursor]!)) {
      const step = saved[cursor++]!;
      result.push(restoreStep(step));
    }
    cursor++;
    result.push(message);
  }
  for (const step of saved.slice(cursor)) result.push(restoreStep(step));
  return result;

  function restoreStep(step: ChatMessage) {
    if (step.runInterruption?.startMessageId) {
      const index = source.findIndex(({ id }) => id === step.runInterruption?.startMessageId);
      if (index >= 0) return { ...step, runInterruption: { ...step.runInterruption, startMessageId: anchors[index]!.id } };
    }
    return existingById.get(step.id) ?? step;
  }
}

/** Repair only transcripts previously imported by this adapter. */
export function repairCodexHistory(sessionId: string, existing: ChatMessage[], history: ReadonlyMap<string, ChatMessage[]>) {
  let changed = false;
  existing = existing.map((message) => {
    const calls = message.toolCalls;
    const call = calls?.[0];
    if (calls?.length !== 1 || !call?.executionOrigin || call.name.startsWith("cli.") || message.id !== `codex-${call.id}`)
      return message;
    changed = true;
    return { ...message, toolCalls: [{ ...call, name: externalToolCallIdentity("codex", call).name }] };
  });
  let importedCount = 0;
  let importedEnd = 0;
  for (; importedEnd < existing.length; importedEnd++) {
    const message = existing[importedEnd]!;
    if (message.id === `${sessionId}-${importedCount}`) importedCount++;
    else if (!importedCount || isText(message) || !message.id.startsWith("codex-")) break;
  }
  const saved = [...history.values()];
  const imported = existing.slice(0, importedEnd);
  const priorSource: ChatMessage[] = [];
  let textCount = 0;
  for (const turn of saved) {
    textCount += turn.filter(isText).length;
    if (textCount > importedCount) break;
    priorSource.push(...turn);
  }
  let repaired = importedCount ? mergeCodexTools(imported, priorSource) : undefined;
  const result = repaired ?? [...imported];
  const priorIds = new Set(existing.map(({ id }) => id));
  for (let start = importedEnd; start < existing.length;) {
    let end = start + 1;
    while (end < existing.length && existing[end]?.role !== "user") end++;
    const turn = existing.slice(start, end);
    const user = turn[0];
    const matching = user?.role === "user" && user.id.startsWith("codex-") && turn.every(({ id }) => id.startsWith("codex-"))
      ? saved.filter((source) => source.find(({ role }) => role === "user")?.content.trim() === user.content.trim())
      : [];
    const merged = matching.length === 1 ? mergeCodexTools(turn, matching[0]!) : undefined;
    if (merged && merged.every(({ id }) => !priorIds.has(id) || turn.some((message) => message.id === id))) {
      repaired ??= merged;
      result.push(...merged);
    } else result.push(...turn);
    start = end;
  }
  return repaired || changed ? result : undefined;
}
