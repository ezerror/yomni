import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readFile, rename, writeFile } from "node:fs/promises";

export interface PiChatBinding {
  file: string;
  history: string;
  cwd: string;
  count?: number;
  leaf?: string | null;
  inputKey?: string;
  adopted?: true;
}

export function piConversationDirectory(storage: string, sessionId: string) {
  return join(storage, "sessions", createHash("sha256").update(sessionId).digest("hex"));
}

export async function readPiChatBinding(directory: string): Promise<PiChatBinding | undefined> {
  try {
    return JSON.parse(await readFile(join(directory, "yomni-state.json"), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export async function savePiChatBinding(directory: string, binding: PiChatBinding) {
  const target = join(directory, "yomni-state.json");
  const temporary = target + ".tmp";
  await writeFile(temporary, JSON.stringify(binding), { mode: 0o600 });
  await rename(temporary, target);
}

interface PiEntry {
  id: string;
  parentId: string | null;
  type: string;
  message?: any;
  firstKeptEntryId?: string;
}

/** Pi's documented version 3 session format, used while the CLI is stopped. */
export class PiSessionFile {
  private constructor(
    readonly file: string,
    readonly cwd: string,
    private readonly entries: PiEntry[],
  ) {}

  static open(file: string) {
    const [header, ...entries] = readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line));
    if (header?.type !== "session" || header.version !== 3 || typeof header.cwd !== "string")
      throw new Error("This Pi session format cannot be resumed by Yomni.");
    return new PiSessionFile(file, header.cwd, entries);
  }

  static existing(file: string) {
    try {
      return PiSessionFile.open(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  static create(cwd: string, directory: string) {
    const timestamp = new Date().toISOString();
    const id = randomUUID();
    const file = join(directory, `${timestamp.replace(/[:.]/g, "-")}_${id}.jsonl`);
    writeFileSync(file, JSON.stringify({ type: "session", version: 3, id, timestamp, cwd }) + "\n", { flag: "wx", mode: 0o600 });
    return new PiSessionFile(file, cwd, []);
  }

  get leaf() {
    return this.entries.at(-1)?.id ?? null;
  }

  entriesAfter(id: string | null) {
    const index = id === null ? -1 : this.entries.findIndex((entry) => entry.id === id);
    if (id !== null && index === -1) throw new Error("Pi session history is incomplete.");
    return this.entries.slice(index + 1);
  }

  branch(leaf = this.leaf) {
    const byId = new Map(this.entries.map((entry) => [entry.id, entry]));
    const result: PiEntry[] = [];
    for (let id = leaf; id;) {
      const entry = byId.get(id);
      if (!entry) throw new Error("Pi session history is incomplete.");
      byId.delete(id);
      result.push(entry);
      id = entry.parentId;
    }
    return result.reverse();
  }

  append(type: string, fields: Record<string, unknown>) {
    const entry = {
      ...fields,
      type,
      id: randomUUID().replaceAll("-", "").slice(0, 12),
      parentId: this.leaf,
      timestamp: new Date().toISOString(),
    };
    appendFileSync(this.file, JSON.stringify(entry) + "\n");
    this.entries.push(entry);
    return entry.id;
  }
}
