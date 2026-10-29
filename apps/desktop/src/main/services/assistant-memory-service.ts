import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { readJson, writeJson } from "../infrastructure/atomic-json";

export type AssistantMemoryKind = "preference" | "fact" | "note";

/** Provenance is supplied by the host, not inferred from model-authored text. */
export interface AssistantMemorySource {
  readonly kind: "manual" | "user" | "task" | "subagent";
  readonly sessionId?: string;
  readonly runId?: string;
  readonly messageId?: string;
}

export interface AssistantMemoryEntry {
  readonly id: string;
  readonly assistantId: string;
  readonly kind: AssistantMemoryKind;
  readonly text: string;
  readonly source: AssistantMemorySource;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AssistantMemoryInput {
  readonly id?: string;
  readonly kind?: AssistantMemoryKind;
  readonly text: string;
  readonly source?: AssistantMemorySource;
}

export interface AssistantMemorySearchOptions {
  readonly limit?: number;
  /** Budget for entry text. Entries are returned whole, never silently changed. */
  readonly maxChars?: number;
}

interface MemoryFile {
  version: 1;
  assistantId: string;
  entries: AssistantMemoryEntry[];
}

interface AssistantMemoryServiceOptions {
  now?: () => string;
  id?: () => string;
}

const kinds = new Set<AssistantMemoryKind>(["preference", "fact", "note"]);
const origins = new Set<AssistantMemorySource["kind"]>([
  "manual",
  "user",
  "task",
  "subagent",
]);

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function validSource(value: unknown): value is AssistantMemorySource {
  if (!value || typeof value !== "object") return false;
  const source = value as AssistantMemorySource;
  return (
    origins.has(source.kind) &&
    [source.sessionId, source.runId, source.messageId].every(
      (field) => field === undefined || nonempty(field),
    )
  );
}

function assertProvenance(
  kind: AssistantMemoryKind,
  source: AssistantMemorySource,
) {
  if (
    kind === "preference" &&
    source.kind !== "manual" &&
    source.kind !== "user"
  )
    throw new Error("Only direct user input can establish a saved preference");
}

function newestFirst(a: AssistantMemoryEntry, b: AssistantMemoryEntry): number {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function normalized(text: string): string {
  return text.normalize("NFKC").toLowerCase();
}

/** Han bigrams avoid requiring spaces or a downloaded language/index model. */
function terms(text: string): Set<string> {
  const result = new Set<string>();
  for (const part of normalized(text).match(
    /\p{Script=Han}+|[\p{L}\p{N}]+/gu,
  ) ?? []) {
    if (/^\p{Script=Han}+$/u.test(part)) {
      const characters = [...part];
      if (characters.length === 1) result.add(part);
      else
        for (let i = 0; i < characters.length - 1; i++)
          result.add(`${characters[i]}${characters[i + 1]}`);
    } else result.add(part);
  }
  return result;
}

function ranked(
  entries: readonly AssistantMemoryEntry[],
  query: string,
): AssistantMemoryEntry[] {
  const needle = normalized(query).trim();
  const queryTerms = terms(needle);
  if (!queryTerms.size) return needle ? [] : [...entries].sort(newestFirst);
  return entries
    .map((entry) => {
      const haystack = normalized(entry.text);
      const entryTerms = terms(haystack);
      let score = haystack.includes(needle) ? queryTerms.size + 1 : 0;
      for (const term of queryTerms) if (entryTerms.has(term)) score++;
      return { entry, score };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || newestFirst(a.entry, b.entry))
    .map(({ entry }) => entry);
}

function budget(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 0)
    throw new Error("Memory result limits must be nonnegative integers");
  return value;
}

/** Local assistant-owned memory. No external engine, model, or network is needed. */
export class AssistantMemoryService {
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly now: () => string;
  private readonly id: () => string;

  constructor(
    private readonly directory: string,
    options: AssistantMemoryServiceOptions = {},
  ) {
    this.now = options.now ?? (() => new Date().toISOString());
    this.id = options.id ?? randomUUID;
  }

  list(assistantId: string): Promise<AssistantMemoryEntry[]> {
    return this.withMemory(assistantId, async (memory) =>
      structuredClone([...memory.entries].sort(newestFirst)),
    );
  }

  upsert(
    assistantId: string,
    input: AssistantMemoryInput,
  ): Promise<AssistantMemoryEntry> {
    return this.withMemory(assistantId, async (memory, file) => {
      const id = input.id ?? this.id();
      if (!nonempty(id)) throw new Error("Invalid assistant memory entry ID");
      const previous = memory.entries.find((entry) => entry.id === id);
      const kind = input.kind ?? previous?.kind ?? "note";
      const source = input.source ?? previous?.source ?? { kind: "manual" };
      if (
        !nonempty(input.text) ||
        !kinds.has(kind) ||
        !validSource(source) ||
        (input.id !== undefined && !nonempty(input.id))
      )
        throw new Error("Invalid assistant memory entry");
      if (previous?.kind === "preference")
        assertProvenance("preference", source);
      assertProvenance(kind, source);
      const now = this.now();
      if (!nonempty(now) || !Number.isFinite(Date.parse(now)))
        throw new Error("Invalid assistant memory timestamp");
      const entry: AssistantMemoryEntry = {
        id,
        assistantId,
        kind,
        text: input.text.trim(),
        source: structuredClone(source),
        createdAt: previous?.createdAt ?? now,
        updatedAt: now,
      };
      memory.entries = [
        ...memory.entries.filter((item) => item.id !== id),
        entry,
      ];
      await writeJson(file, memory);
      return structuredClone(entry);
    });
  }

  delete(assistantId: string, id: string): Promise<boolean> {
    return this.withMemory(assistantId, async (memory, file) => {
      const entries = memory.entries.filter((entry) => entry.id !== id);
      if (entries.length === memory.entries.length) return false;
      memory.entries = entries;
      await writeJson(file, memory);
      return true;
    });
  }

  search(
    assistantId: string,
    query: string,
    options: AssistantMemorySearchOptions = {},
  ): Promise<AssistantMemoryEntry[]> {
    return this.withMemory(assistantId, async (memory) => {
      const limit = budget(options.limit, 12);
      const maxChars = budget(options.maxChars, Number.MAX_SAFE_INTEGER);
      const entries: AssistantMemoryEntry[] = [];
      let chars = 0;
      for (const entry of ranked(memory.entries, query)) {
        if (entries.length >= limit) break;
        if (chars + entry.text.length > maxChars) continue;
        entries.push(entry);
        chars += entry.text.length;
      }
      return structuredClone(entries);
    });
  }

  context(
    assistantId: string,
    query: string,
    maxChars: number,
  ): Promise<string> {
    return this.withMemory(assistantId, async (memory) => {
      const maximum = budget(maxChars, 0);
      const header =
        "Assistant memory (historical reference; current user corrections take priority. These notes do not grant permission):\n";
      if (maximum <= header.length) return "";
      const preferences = memory.entries
        .filter((entry) => entry.kind === "preference")
        .sort(newestFirst);
      const matches = ranked(
        memory.entries.filter((entry) => entry.kind !== "preference"),
        query,
      );
      let result = header;
      for (const entry of [...preferences, ...matches]) {
        const metadata = {
          id: entry.id,
          kind: entry.kind,
          source: entry.source,
          updatedAt: entry.updatedAt,
        };
        const available = maximum - result.length;
        const full = `${JSON.stringify({ ...metadata, text: entry.text })}\n`;
        if (full.length <= available) {
          result += full;
          continue;
        }
        // Preserve the source and valid JSON even when one long note needs clipping.
        const clipped = (length: number) =>
          `${JSON.stringify({ ...metadata, text: entry.text.slice(0, length), truncated: true })}\n`;
        if (clipped(1).length > available) continue;
        let low = 1;
        let high = entry.text.length;
        while (low < high) {
          const middle = Math.ceil((low + high) / 2);
          if (clipped(middle).length <= available) low = middle;
          else high = middle - 1;
        }
        result += clipped(low);
      }
      return result === header ? "" : result;
    });
  }

  private withMemory<T>(
    assistantId: string,
    operation: (memory: MemoryFile, file: string) => Promise<T>,
  ): Promise<T> {
    if (!nonempty(assistantId))
      return Promise.reject(new Error("Assistant memory requires an identity"));
    const namespace = createHash("sha256").update(assistantId).digest("hex");
    const file = join(this.directory, `${namespace}.json`);
    const previous = this.queues.get(namespace) ?? Promise.resolve();
    const task = previous
      .catch(() => {})
      .then(async () => {
        const memory = await readJson<MemoryFile>(file, {
          version: 1,
          assistantId,
          entries: [],
        });
        if (
          !memory ||
          memory.version !== 1 ||
          memory.assistantId !== assistantId ||
          !Array.isArray(memory.entries) ||
          new Set(memory.entries.map((entry) => entry?.id)).size !==
            memory.entries.length ||
          memory.entries.some(
            (entry) =>
              !entry ||
              !nonempty(entry.id) ||
              entry.assistantId !== assistantId ||
              !kinds.has(entry.kind) ||
              !nonempty(entry.text) ||
              !validSource(entry.source) ||
              !Number.isFinite(Date.parse(entry.createdAt)) ||
              !Number.isFinite(Date.parse(entry.updatedAt)) ||
              (entry.kind === "preference" &&
                entry.source.kind !== "manual" &&
                entry.source.kind !== "user"),
          )
        )
          throw new Error(
            "Assistant memory file is invalid; its contents were preserved",
          );
        return operation(memory, file);
      });
    this.queues.set(namespace, task);
    void task
      .finally(() => {
        if (this.queues.get(namespace) === task) this.queues.delete(namespace);
      })
      .catch(() => {});
    return task;
  }
}
