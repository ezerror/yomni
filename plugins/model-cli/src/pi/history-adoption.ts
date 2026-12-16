import { mkdir, realpath } from "node:fs/promises";
import { relative } from "node:path";
import { recordMessages } from "@yomni/plugin-sdk/conversation-records";
import { PiFileChanges } from "./file-changes";
import { fromNative, historyKey } from "./native-messages";
import { PiSessionFile, piConversationDirectory, readPiChatBinding, savePiChatBinding } from "./session-file";

export function piHistoryMessages(entries: ReturnType<PiSessionFile["branch"]>) {
  const changes = new PiFileChanges();
  return entries.flatMap((entry) => {
    const message = entry.message;
    if (entry.type !== "message" || !["user", "assistant", "toolResult"].includes(message?.role)) return [];
    const item = { ...fromNative(message), id: `pi-${entry.id}` };
    if (item.role === "tool") return [changes.result(item, message)];
    changes.begin(item.toolCalls);
    return [item];
  });
}

export async function preparePiHistoryAdoption(storage: string, sessionId: string, file: string, cwd: string) {
  const path = await realpath(file);
  const native = PiSessionFile.open(path);
  if (relative(await realpath(cwd), await realpath(native.cwd)))
    throw new Error("Open the Pi session in its original workspace.");
  const messages = piHistoryMessages(native.branch());
  if (!messages.length) throw new Error("The Pi session has no messages to resume.");
  const directory = piConversationDirectory(storage, sessionId);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const binding = await readPiChatBinding(directory);
  if (binding && binding.file !== path) throw new Error("The Pi conversation is bound to a different session.");
  await savePiChatBinding(directory, {
    file: path, cwd, history: historyKey(messages), count: messages.length, leaf: native.leaf,
    branchHash: native.branchHash(), adopted: true,
  });
  return recordMessages(messages);
}
