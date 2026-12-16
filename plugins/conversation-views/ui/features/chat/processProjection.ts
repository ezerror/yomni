import type { ChatMessage, RunInterruption, ToolCall } from "@yomni/contracts";

export type ProcessItem =
  | { kind: "message"; id: string; message: ChatMessage }
  | { kind: "tools"; id: string; calls: ToolCall[]; thoughts: ChatMessage[] };

const projectedMessages = new WeakMap<
  ChatMessage,
  Partial<Record<"thinking" | "content", ChatMessage>>
>();

/** Immutable history objects keep their view identity while the live tail changes. */
function projectedMessage(
  source: ChatMessage,
  part: "thinking" | "content",
): ChatMessage {
  let versions = projectedMessages.get(source);
  if (!versions) {
    versions = {};
    projectedMessages.set(source, versions);
  }
  return (versions[part] ??=
    part === "thinking"
      ? { ...source, content: "", toolCalls: [] }
      : { ...source, thinking: "" });
}

/** Lift user interactions out of collapsible activity without reordering calls. */
export function partitionProcessInteractions(
  items: readonly ProcessItem[],
  isInteraction: (call: ToolCall) => boolean,
) {
  const sections: (
    | { kind: "activity"; id: string; items: ProcessItem[] }
    | { kind: "interaction"; id: string; call: ToolCall }
  )[] = [];
  const append = (item: ProcessItem) => {
    const previous = sections.at(-1);
    if (previous?.kind === "activity") previous.items.push(item);
    else sections.push({ kind: "activity", id: item.id, items: [item] });
  };
  for (const item of items) {
    if (item.kind !== "tools") {
      append(item);
      continue;
    }
    let group: ToolCall[] = [];
    const flush = () => {
      if (group.length)
        append({ ...item, id: `${item.id}-${group[0]!.id}`, calls: group });
      group = [];
    };
    for (const call of item.calls) {
      if (!isInteraction(call)) {
        group.push(call);
        continue;
      }
      flush();
      sections.push({ kind: "interaction", id: call.id, call });
    }
    flush();
  }
  return sections;
}

export function groupTurns(messages: readonly ChatMessage[]) {
  const turns: {
    id: string;
    user?: ChatMessage;
    steps: ChatMessage[];
    interruption?: RunInterruption["status"];
  }[] = [];
  const turnsById = new Map<string, (typeof turns)[number]>();
  const records = new Map(messages.map((message) => [message.id, message]));
  const interruptedStarts = new Set<string>();
  for (const message of records.values()) {
    const start = message.runInterruption?.startMessageId;
    if (start) interruptedStarts.add(start);
  }
  for (const message of records.values()) {
    if (message.runInterruption) {
      const { startMessageId, status } = message.runInterruption;
      const turn = (startMessageId && turnsById.get(startMessageId)) || turns.at(-1);
      if (turn) turn.interruption = status;
      continue;
    }
    const user = message.role === "user" && !message.delegationReport;
    if (user || message.continuationOf || !turns.length || interruptedStarts.has(message.id)) {
      const turn = {
        id: message.id,
        ...(user ? { user: message } : {}),
        steps: [],
      };
      turns.push(turn);
      turnsById.set(turn.id, turn);
    }
    if (!user && !message.continuationOf)
      turns[turns.length - 1]!.steps.push(message);
  }
  return turns;
}

/** Unphased streaming text may still be followed by tool calls. */
export function isLiveFinalAnswer(message?: ChatMessage): boolean {
  return (
    !!message &&
    message.phase === "final_answer" &&
    !message.toolCalls?.some((call) => call.activityOrder === undefined)
  );
}

export function finalProcessAnswer(last: ChatMessage | undefined, running: boolean) {
  return !running && last && !last.toolCalls?.length && last.phase !== "commentary"
    ? last
    : undefined;
}

/** Display-only projection. Never rewrites the stored or provider-facing history. */
export function projectProcess(
  messages: readonly ChatMessage[],
  running: boolean,
) {
  const assistants = messages.filter((m) => m.role === "assistant");
  const last = assistants.at(-1);
  const final = finalProcessAnswer(last, running);
  const items: ProcessItem[] = [];
  const seenCallIds = new Set<string>();
  const ordered = new Map<string, ChatMessage[]>();
  for (const message of assistants) {
    if (message.activityOrder === undefined || !message.sourceRunId) continue;
    const run = ordered.get(message.sourceRunId) ?? [];
    run.push(message);
    ordered.set(message.sourceRunId, run);
  }
  for (const run of ordered.values())
    run.sort((a, b) => b.activityOrder! - a.activityOrder!);
  for (const source of assistants) {
    const message =
      source.activityOrder !== undefined && source.sourceRunId
        ? (ordered.get(source.sourceRunId)?.pop() ?? source)
        : source;
    if (message.thinking)
      items.push({
        kind: "message",
        id: `${message.id}-thinking`,
        message: projectedMessage(message, "thinking"),
      });
    if (message !== final && message.content) {
      items.push({
        kind: "message",
        id: message.id,
        message: projectedMessage(message, "content"),
      });
    }
    const calls = (message.toolCalls ?? []).filter((call) => {
      if (seenCallIds.has(call.id)) return false;
      seenCallIds.add(call.id);
      return true;
    });
    if (calls.length) {
      let group = items.at(-1);
      if (group?.kind !== "tools") {
        group = {
          kind: "tools",
          id: `${calls[0]!.id}-tools`,
          calls: [],
          thoughts: [],
        };
        items.push(group);
      }
      group.calls.push(...calls);
    }
  }
  return { items, final, last };
}

/** Order saved activity and the live tail the same way for the timeline and find. */
export function projectConversationProcess(
  steps: readonly ChatMessage[],
  running: boolean,
  live?: ChatMessage,
  pendingActivity: readonly ChatMessage[] = [],
) {
  if (!live && !pendingActivity.length) return projectProcess(steps, running);
  const process = [...steps, ...pendingActivity];
  if (live) {
    const savedCallIds = new Set(
      steps.flatMap((message) => message.toolCalls?.map((call) => call.id) ?? []),
    );
    const calls = (live.toolCalls ?? []).filter((call) => !savedCallIds.has(call.id));
    for (const call of calls) {
      if (call.activityOrder === undefined) continue;
      process.push({
        ...live,
        id: `${call.id}:call`,
        activityOrder: call.activityOrder,
        content: "",
        thinking: "",
        toolCalls: [call],
      });
    }
    process.push({
      ...live,
      content: isLiveFinalAnswer(live) ? "" : live.content,
      toolCalls: calls.filter((call) => call.activityOrder === undefined),
    });
  }
  return projectProcess(process, running);
}

export function toolGroupLabel(
  calls: readonly ToolCall[],
  zh: boolean,
): string {
  const labels = new Set(
    calls.map(({ name }) => {
      if (
        /^(filesystem_read|glob_files|grep_search|research_project)$/.test(name)
      )
        return zh ? "读取和搜索文件" : "Read and searched files";
      if (/^workspace_/.test(name)) return zh ? "编辑文件" : "Edited files";
      if (/^terminal_/.test(name)) return zh ? "运行命令" : "Ran commands";
      if (/^browser_/.test(name)) return zh ? "操作浏览器" : "Used browser";
      if (/^(web|fetch|search)/.test(name))
        return zh ? "检索网页" : "Searched the web";
      return zh ? "调用工具" : "Used tools";
    }),
  );
  return [...labels].join(zh ? "、" : ", ");
}

/** Group only the rendered activity. Search and the model retain the original
 * messages. A live preview, commentary or native progress item is a boundary. */
export function compactActivity(items: readonly ProcessItem[], activeId?: string) {
  const visible: ProcessItem[] = [];
  let group: Extract<ProcessItem, { kind: "tools" }> | undefined;
  const pending: Extract<ProcessItem, { kind: "message" }>[] = [];
  const flush = () => {
    if (group) {
      group.thoughts.push(...pending.map(item => item.message));
    } else {
      visible.push(...pending);
    }
    pending.length = 0;
  };
  for (const item of items) {
    if (item.kind === "message" && item.message.thinking && item.message.id !== activeId) {
      if (item.message.thinking.trim()) pending.push(item);
      continue;
    }
    if (item.kind === "message" || item.calls.some(call => call.cliActivity && call.cliActivity.kind !== "file-read")) {
      flush();
      group = undefined;
      visible.push(item);
      continue;
    }
    const thoughts = [...pending.map(entry => entry.message), ...item.thoughts];
    pending.length = 0;
    if (group) {
      group.calls.push(...item.calls);
      group.thoughts.push(...thoughts);
    } else {
      group = { ...item, calls: [...item.calls], thoughts };
      visible.push(group);
    }
  }
  flush();
  return visible;
}
