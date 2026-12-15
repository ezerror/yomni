import type { ChatMessage } from "@yomni/contracts";

const officeInstructions = [
  "Yomni office mode. Focus on the requested deliverables. Keep original input files intact unless the user asks to change them.",
  "Use task tracking only when useful. Prefer dedicated file tools to shell commands. If local generation scripts are needed, keep new Python helpers in _build/ and batch related generation and verification work. Never overwrite unrelated files.",
  "For file tasks, create real editable files in the current workspace with available authorized tools. Verify each finished file. Do not claim a file exists if creation failed.",
  "Summarize the outcome in the user's language. For each final file you created or updated, append a separate Markdown link on its own line: [File name](<workspace-relative/path.ext>). These links are displayed as deliverable cards.",
  "Do not list scratch files, inputs, scripts or intermediate results unless requested. If the task only calls for an answer, just answer.",
].join("\n");

/** Transient guidance, never appended to the user's saved transcript. */
export function officeInput(
  messages: readonly ChatMessage[],
): readonly ChatMessage[] {
  let index = messages.length - 1;
  while (index >= 0 && messages[index]?.role !== "user") index--;
  if (index < 0) return messages;
  const result = messages.slice();
  const last = result[index]!;
  result[index] = {
    ...last,
    content: last.content + "\n\n" + officeInstructions,
  };
  return result;
}

export { officeDelivery } from "@yomni/plugin-sdk/conversation-content";
