import type { ChatMessage, ToolCall } from "@modera/contracts";

export type ProcessItem =
  | { kind: "message"; id: string; message: ChatMessage }
  | { kind: "tools"; id: string; calls: ToolCall[]; thoughts: ChatMessage[] };

/** Keep an interaction boundary in the visible timeline without changing history. */
export function splitProcessAtTool(items: readonly ProcessItem[], callId: string): { before: ProcessItem[]; after: ProcessItem[] } {
  const before: ProcessItem[] = [];
  const after: ProcessItem[] = [];
  let passed = false;
  for (const item of items) {
    if (item.kind !== "tools") {
      (passed ? after : before).push(item);
      continue;
    }
    const index = item.calls.findIndex(call => call.id === callId);
    if (index < 0) {
      (passed ? after : before).push(item);
      continue;
    }
    if (index > 0) before.push({ ...item, id: `${item.id}-before`, calls: item.calls.slice(0, index) });
    if (index + 1 < item.calls.length) after.push({ ...item, id: `${item.id}-after`, calls: item.calls.slice(index + 1) });
    passed = true;
  }
  return { before, after };
}

export function groupTurns(messages: readonly ChatMessage[]) {
  const turns: { id: string; user?: ChatMessage; steps: ChatMessage[] }[] = [];
  for (const message of new Map(messages.map(message => [message.id, message])).values()) {
    const user = message.role === "user" && !message.delegationReport;
    if (user || !turns.length) turns.push({ id: message.id, ...(user ? { user: message } : {}), steps: [] });
    if (!user) turns[turns.length - 1]!.steps.push(message);
  }
  return turns;
}

/** Unphased streaming text may still be followed by tool calls. */
export function isLiveFinalAnswer(message?: ChatMessage): boolean {
  return !!message && !message.toolCalls?.length && message.phase === "final_answer";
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
        message: { ...message, content: "", toolCalls: [] },
      });
    if (message !== final && message.content) {
      items.push({
        kind: "message",
        id: message.id,
        message: { ...message, thinking: "" },
      });
    }
    const calls = (message.toolCalls ?? []).filter(call => {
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
        /^(workspace_read|glob_files|grep_search|research_project)$/.test(name)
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
