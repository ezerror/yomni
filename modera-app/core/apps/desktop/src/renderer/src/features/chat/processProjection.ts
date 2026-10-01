import type { ChatMessage, ToolCall } from "@modera/contracts";

export type ProcessItem =
  | { kind: "message"; id: string; message: ChatMessage }
  | { kind: "tools"; id: string; calls: ToolCall[]; thoughts: ChatMessage[] };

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
    if (message.toolCalls?.length) {
      let group = items.at(-1);
      if (group?.kind !== "tools") {
        group = {
          kind: "tools",
          id: `${message.id}-tools`,
          calls: [],
          thoughts: [],
        };
        items.push(group);
      }
      group.calls.push(...message.toolCalls);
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
