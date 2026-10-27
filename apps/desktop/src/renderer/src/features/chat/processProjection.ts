import type { ChatMessage, ToolCall } from "@anypal/contracts";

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

/** Keep an interaction boundary in the visible timeline without changing history. */
export function splitProcessAtTool(
  items: readonly ProcessItem[],
  callId: string,
): { before: ProcessItem[]; after: ProcessItem[] } {
  const before: ProcessItem[] = [];
  const after: ProcessItem[] = [];
  let passed = false;
  for (const item of items) {
    if (item.kind !== "tools") {
      (passed ? after : before).push(item);
      continue;
    }
    const index = item.calls.findIndex((call) => call.id === callId);
    if (index < 0) {
      (passed ? after : before).push(item);
      continue;
    }
    if (index > 0)
      before.push({
        ...item,
        id: `${item.id}-before`,
        calls: item.calls.slice(0, index),
      });
    if (index + 1 < item.calls.length)
      after.push({
        ...item,
        id: `${item.id}-after`,
        calls: item.calls.slice(index + 1),
      });
    passed = true;
  }
  return { before, after };
}

export function groupTurns(messages: readonly ChatMessage[]) {
  const turns: { id: string; user?: ChatMessage; steps: ChatMessage[] }[] = [];
  for (const message of new Map(
    messages.map((message) => [message.id, message]),
  ).values()) {
    const user = message.role === "user" && !message.delegationReport;
    if (user || !turns.length)
      turns.push({
        id: message.id,
        ...(user ? { user: message } : {}),
        steps: [],
      });
    if (!user) turns[turns.length - 1]!.steps.push(message);
  }
  return turns;
}

/** Unphased streaming text may still be followed by tool calls. */
export function isLiveFinalAnswer(message?: ChatMessage): boolean {
  return (
    !!message && !message.toolCalls?.length && message.phase === "final_answer"
  );
}

/** Display-only projection. Never rewrites the stored or provider-facing history. */
export function projectProcess(
  messages: readonly ChatMessage[],
  running: boolean,
) {
  const assistants = messages.filter((m) => m.role === "assistant");
  const last = assistants.at(-1);
  const final =
    !running && last && !last.toolCalls?.length && last.phase !== "commentary"
      ? last
      : undefined;
  const items: ProcessItem[] = [];
  const seenCallIds = new Set<string>();
  for (const message of assistants) {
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
