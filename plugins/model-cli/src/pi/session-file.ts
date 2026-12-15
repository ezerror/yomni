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
  /** Content identity of the confirmed native branch, independent of its file path. */
  branchHash?: string;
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
  private readonly byId = new Map<string, PiEntry>();

  private constructor(
    readonly file: string,
    readonly cwd: string,
    private readonly entries: PiEntry[],
    private readonly sessionId: string | undefined,
  ) {
    for (const entry of entries) {
      if (typeof entry?.id !== "string" || !entry.id || this.byId.has(entry.id) ||
          (entry.parentId !== null && (typeof entry.parentId !== "string" || !entry.parentId)))
        throw new Error("Pi session history has invalid branch entries.");
      this.byId.set(entry.id, entry);
    }
  }

  static open(file: string) {
    const [header, ...entries] = readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line));
    if (header?.type !== "session" || header.version !== 3 || typeof header.cwd !== "string")
      throw new Error("This Pi session format cannot be resumed by Yomni.");
    return new PiSessionFile(file, header.cwd, entries, header.id);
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
    return new PiSessionFile(file, cwd, [], id);
  }

  get leaf() {
    return this.entries.at(-1)?.id ?? null;
  }

  entriesAfter(id: string | null) {
    // A terminal can select an older fork, then append there. File order
    // includes abandoned paths and can omit earlier entries on the new path.
    const confirmed = new Set(this.branch(id).map(entry => entry.id));
    return this.branch().filter(entry => !confirmed.has(entry.id));
  }

  branchHash(leaf = this.leaf) {
    const hash = createHash("sha256").update(JSON.stringify([this.sessionId, this.cwd]));
    for (const entry of this.branch(leaf)) hash.update("\n").update(JSON.stringify(entry));
    return hash.digest("hex");
  }

  branch(leaf = this.leaf) {
    const result: PiEntry[] = [];
    for (let id = leaf; id;) {
      const entry = this.byId.get(id);
      if (!entry || result.length >= this.byId.size) throw new Error("Pi session history is incomplete.");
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
    this.byId.set(entry.id, entry);
    return entry.id;
  }
}
