import { z } from "zod";
import type { ConfigurationScope } from "@anypal/contracts";
import type { McpServerConfig, ConnectorSource } from "@anypal/contracts";
import { randomUUID } from "node:crypto";
import type { SecretCodec } from "./secret-codec";
import { readJson, writeJson } from "./atomic-json";

const rowSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().trim().min(1).max(200),
    definitionId: z.string().optional(),
    source: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("builtin") }).strict(),
      z.object({ kind: z.literal("custom") }).strict(),
      z
        .object({
          kind: z.literal("plugin"),
          pluginId: z.string(),
          name: z.string(),
        })
        .strict(),
    ]),
    sealed: z.string().min(1),
    approvedConfiguration: z.string().nullable(),
  })
  .strict();
const settingsSchema = z
  .object({
    id: z.string(),
    projectId: z.string().nullable(),
    sessionId: z.string().optional(),
    enabled: z.boolean(),
  })
  .strict();
const schema = z
  .object({
    version: z.literal(1),
    records: z.array(rowSchema),
    settings: z.array(settingsSchema),
  })
  .strict();
export type ConnectorRecord = z.infer<typeof rowSchema>;
type State = z.infer<typeof schema>;
export interface ConnectorPayload {
  values?: Record<string, string>;
  config?: Omit<McpServerConfig, "id">;
}
export class ConnectorStore {
  private state: State = { version: 1, records: [], settings: [] };
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly file: string,
    private readonly codec: SecretCodec,
  ) {}
  async initialize() {
    this.state = schema.parse(await readJson(this.file, this.state));
    if (
      new Set(this.state.records.map((row) => row.id)).size !==
      this.state.records.length
    )
      throw new Error("Duplicate connector record");
    const keys = this.state.settings.map((row) =>
      JSON.stringify([row.id, row.projectId, row.sessionId]),
    );
    if (new Set(keys).size !== keys.length)
      throw new Error("Duplicate connector scope");
  }
  list() {
    return this.state.records;
  }
  get(id: string) {
    return this.state.records.find((row) => row.id === id);
  }
  async payload(row: ConnectorRecord): Promise<ConnectorPayload> {
    return z
      .object({
        values: z.record(z.string()).optional(),
        config: z.record(z.unknown()).optional(),
      })
      .strict()
      .parse(
        JSON.parse(await this.codec.decrypt(row.sealed)),
      ) as ConnectorPayload;
  }
  private mutate(
    operation: (state: State) => Promise<void> | void,
  ): Promise<void> {
    const result = this.queue.then(async () => {
      const next = structuredClone(this.state);
      await operation(next);
      await writeJson(this.file, next);
      this.state = next;
    });
    this.queue = result.catch(() => {});
    return result;
  }
  async save(
    input: {
      id?: string;
      name: string;
      definitionId?: string | undefined;
      source: ConnectorSource;
    },
    payload: ConnectorPayload,
  ) {
    const id = input.id ?? `connector:${randomUUID()}`;
    const sealed = await this.codec.encrypt(JSON.stringify(payload));
    const row = rowSchema.parse({
      ...input,
      id,
      sealed,
      approvedConfiguration: null,
    });
    await this.mutate((state) => {
      state.records = [...state.records.filter((row) => row.id !== id), row];
    });
    return id;
  }
  async import(configurations: readonly Omit<McpServerConfig, "id">[]) {
    const records = await Promise.all(
      configurations.map(async (config) => ({
        id: `connector:${randomUUID()}`,
        name: config.name,
        source: { kind: "custom" as const },
        sealed: await this.codec.encrypt(JSON.stringify({ config })),
        approvedConfiguration: null as string | null,
      })),
    );
    await this.mutate((state) => {
      state.records.push(...records);
    });
    return records.map((row) => row.id);
  }
  remove(id: string) {
    return this.mutate((state) => {
      state.records = state.records.filter((row) => row.id !== id);
      state.settings = state.settings.filter((row) => row.id !== id);
    });
  }
  approve(id: string, configuration: string) {
    return this.mutate((state) => {
      const row = state.records.find((row) => row.id === id);
      if (!row) throw new Error("Connector configuration was removed");
      row.approvedConfiguration = configuration;
    });
  }
  setting(id: string, scope: ConfigurationScope, defaultValue = false) {
    const global = this.state.settings.find(
      (row) => row.id === id && row.projectId === null && !row.sessionId,
    );
    const project =
      scope.projectId === null
        ? undefined
        : this.state.settings.find(
            (row) =>
              row.id === id &&
              row.projectId === scope.projectId &&
              !row.sessionId,
          );
    const session = !scope.sessionId
      ? undefined
      : this.state.settings.find(
          (row) =>
            row.id === id &&
            row.projectId === scope.projectId &&
            row.sessionId === scope.sessionId,
        );
    return {
      enabled:
        session?.enabled ?? project?.enabled ?? global?.enabled ?? defaultValue,
      source: session
        ? ("overlay" as const)
        : project
          ? ("project" as const)
          : global
            ? ("global" as const)
            : ("default" as const),
      override: scope.projectId === null ? null : (project?.enabled ?? null),
    };
  }
  scopes(): ConfigurationScope[] {
    return [
      { projectId: null },
      ...this.state.settings
        .filter((row) => row.projectId !== null || row.sessionId)
        .map(({ projectId, sessionId }) => ({
          projectId,
          ...(sessionId ? { sessionId } : {}),
        })),
    ];
  }
  setEnabled(id: string, enabled: boolean | null, scope: ConfigurationScope) {
    return this.mutate((state) => {
      state.settings = state.settings.filter(
        (row) =>
          !(
            row.id === id &&
            row.projectId === scope.projectId &&
            row.sessionId === scope.sessionId
          ),
      );
      if (enabled !== null) state.settings.push({ id, enabled, ...scope });
    });
  }
  flush() {
    return this.queue;
  }
}
