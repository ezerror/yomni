import { lstat, open } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { AgentSessionHistoryMessage } from "@yomni/contracts/model-cli";
import { snapshotLines, transcriptCursor } from "./transcript-lines";
import { transcriptVersion } from "./transcript-range";

type Row = Record<string, unknown>;
const object = (item: unknown): Row =>
  item && typeof item === "object" && !Array.isArray(item) ? (item as Row) : {};
const text = (item: unknown) =>
  typeof item === "string" && item.trim() ? item.trim() : undefined;
const date = (value: unknown) => {
  if (typeof value !== "number" && typeof value !== "string") return;
  const d = new Date(value);
  if (Number.isFinite(d.getTime())) return d;
};
async function info(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
async function* rows(
  path: string,
  signal: AbortSignal,
  cursor: ReturnType<typeof transcriptCursor>,
) {
  const file = await open(path);
  try {
    const source = file.createReadStream({ autoClose: false, signal });
    try {
      for await (const line of snapshotLines(source, cursor, signal)) {
        signal.throwIfAborted();
        let value;
        try {
          value = JSON.parse(line);
        } catch {
          continue;
        }
        yield object(value);
      }
    } finally {
      source.destroy();
    }
  } finally {
    await file.close();
  }
}
export async function kimiIndexVersion(path: string) {
  const file = await info(path);
  return file?.isFile() ? transcriptVersion(file) : "absent";
}
export async function kimiIndex(root: string, signal: AbortSignal) {
  const path = join(root, "session_index.jsonl");
  const workspaces = new Map<string, string>();
  const cursor = transcriptCursor();
  let version = "absent",
    partial = false;
  try {
    version = await kimiIndexVersion(path);
    if (version !== "absent")
      for await (const row of rows(path, signal, cursor)) {
        const id = text(row.sessionId),
          cwd = text(row.workDir);
        if (id && cwd) workspaces.set(id, cwd);
      }
  } catch {
    signal.throwIfAborted();
    partial = true;
  }
  return {
    path,
    version,
    workspaces,
    partial: partial || !!cursor.skippedRecords.length,
  };
}
export async function kimiState(path: string, signal: AbortSignal) {
  const file = await open(path);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 16 * 1024 * 1024) return;
    let data;
    try {
      data = JSON.parse(await file.readFile({ encoding: "utf8", signal }));
    } catch (error) {
      if (error instanceof SyntaxError) return;
      throw error;
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) return;
    const state = object(data);
    const folder = dirname(path),
      id = basename(folder);
    const main =
      Object.entries(object(state.agents)).find(
        ([, agent]) =>
          object(agent).type === "main" && object(agent).parentAgentId == null,
      )?.[0] ?? "main";
    if (!main || /[\\/:]/.test(main) || main === "." || main === "..") return;
    const agents = join(folder, "agents"),
      primary = join(agents, main);
    for (const dir of [agents, primary]) {
      const item = await info(dir);
      if (item && !item.isDirectory()) return;
    }
    return {
      id,
      wire: join(primary, "wire.jsonl"),
      version: transcriptVersion(stat),
      title: text(state.title),
      prompt: text(state.lastPrompt),
      createdAt: date(state.createdAt)?.toISOString(),
      updatedAt: date(state.updatedAt) ?? stat.mtime,
    };
  } finally {
    await file.close();
  }
}

export async function kimiMessages(
  path: string | undefined,
  signal: AbortSignal,
  cursor: ReturnType<typeof transcriptCursor>,
) {
  const messages: AgentSessionHistoryMessage[] = [];
  let model: string | undefined;
  const pending: string[] = [];
  function flush() {
    const answer = pending.join("").trim();
    if (answer) messages.push({ role: "assistant", text: answer });
    pending.length = 0;
  }
  if (path)
    for await (const row of rows(path, signal, cursor)) {
      if (row.type === "config.update") model = text(row.modelAlias) ?? model;
      if (row.type === "usage.record") model = text(row.model) ?? model;
      if (row.type === "context.append_message") {
        const message = object(row.message);
        if (message.role !== "user" || object(message.origin).kind !== "user")
          continue;
        const content = message.content;
        const input = Array.isArray(content)
          ? content
              .map((item) => {
                if (typeof item === "string") return text(item);
                const part = object(item);
                return !part.type || part.type === "text"
                  ? text(part.text)
                  : undefined;
              })
              .filter(Boolean)
              .join("\n")
          : text(content);
        if (input) {
          flush();
          messages.push({ role: "user", text: input });
        }
      }
      if (row.type === "context.append_loop_event") {
        const event = object(row.event),
          part = object(event.part);
        if (
          event.type === "content.part" &&
          part.type === "text" &&
          typeof part.text === "string"
        )
          pending.push(part.text);
        if (event.type === "step.end") flush();
      }
    }
  flush();
  return { messages, model };
}
