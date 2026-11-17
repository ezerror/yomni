import { mkdir, readFile, rename, writeFile, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import {
  preferenceScopeKey,
  preferenceScopeLayers,
  type PreferenceScope,
} from "@yomni/contracts/preference-scope";
import { z } from "zod";
import { missing } from "./local-skill";

const scope = z
  .object({
    projectId: z.string().min(1).optional(),
    sessionId: z.string().min(1).optional(),
  })
  .strict();
const schema = z
  .object({
    version: z.literal(1),
    roots: z.array(z.object({ id: z.string(), path: z.string() }).strict()),
    overrides: z.record(z.record(z.boolean())),
    installed: z.array(
      z
        .object({
          id: z.string(),
          file: z.string(),
          invocationId: z.string(),
          source: z.string().optional(),
          iconUrl: z.string().optional(),
          scope,
          resource: z.string().optional(),
        })
        .strict(),
    ),
  })
  .strict();
export type SkillPreferencesData = z.infer<typeof schema>;
export class SkillPreferences {
  private data: SkillPreferencesData = {
    version: 1,
    roots: [],
    overrides: {},
    installed: [],
  };
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly path: string) {}
  async initialize() {
    const source = await readFile(this.path, "utf8").catch((error: unknown) => {
      if (missing(error)) return undefined;
      throw error;
    });
    if (source !== undefined) this.data = schema.parse(JSON.parse(source));
  }
  snapshot() {
    return structuredClone(this.data);
  }
  update(
    action: (draft: SkillPreferencesData) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const operation = this.queue.then(async () => {
      signal?.throwIfAborted();
      const next = this.snapshot();
      action(next);
      schema.parse(next);
      await mkdir(dirname(this.path), { recursive: true });
      const temporary = `${this.path}.${randomUUID()}.tmp`;
      try {
        signal?.throwIfAborted();
        await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, {
          flag: "wx",
        });
        signal?.throwIfAborted();
        await rename(temporary, this.path);
        this.data = next;
      } finally {
        await rm(temporary, { force: true });
      }
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
  async setEnabled(
    ids: readonly string[],
    enabled: boolean | null,
    scope: PreferenceScope,
    signal?: AbortSignal,
  ) {
    await this.update((draft) => {
      const key = preferenceScopeKey(scope),
        values = draft.overrides[key] ?? {};
      for (const id of ids) {
        if (enabled === null) delete values[id];
        else values[id] = enabled;
      }
      if (Object.keys(values).length) draft.overrides[key] = values;
      else delete draft.overrides[key];
    }, signal);
  }
  enabled(id: string, scope: PreferenceScope) {
    const scopeOverride =
      this.data.overrides[preferenceScopeKey(scope)]?.[id] ?? null;
    for (const layer of preferenceScopeLayers(scope)) {
      const value = this.data.overrides[layer.key]?.[id];
      if (value !== undefined)
        return {
          scopeEnabled: value,
          scopeSource: layer.source,
          scopeOverride,
        };
    }
    return {
      scopeEnabled: true,
      scopeSource: "default" as const,
      scopeOverride,
    };
  }
  async close() {
    await this.queue;
  }
}
