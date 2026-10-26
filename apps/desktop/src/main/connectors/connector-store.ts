import { z } from "zod";
import type { ConnectorSource } from "@anypal/contracts";
import type { SecretCodec } from "../infrastructure/model-profile-repository";
import { readJson, writeJson } from "../infrastructure/atomic-json";

export interface ConnectorRecord {
  id: string;
  definitionId: string;
  name: string;
  source: ConnectorSource;
  sealedValues: string;
}

const schema = z
  .object({
    version: z.literal(1),
    instances: z.array(
      z
        .object({
          id: z.string().startsWith("connector:"),
          definitionId: z.string().min(1).max(200),
          name: z.string().min(1).max(200),
          source: z.discriminatedUnion("kind", [
            z.object({ kind: z.literal("builtin") }).strict(),
            z
              .object({
                kind: z.literal("plugin"),
                pluginId: z.string(),
                name: z.string(),
              })
              .strict(),
          ]),
          sealedValues: z.string(),
        })
        .strict(),
    ),
  })
  .strict();

/** Account instances are host-owned. Only encrypted field values are persisted. */
export class ConnectorStore {
  private rows: readonly ConnectorRecord[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly file: string,
    private readonly codec: SecretCodec,
  ) {}

  async initialize() {
    const data = schema.parse(
      await readJson(this.file, { version: 1, instances: [] }),
    );
    if (
      new Set(data.instances.map((row) => row.id)).size !==
      data.instances.length
    )
      throw new Error("Duplicate connector instance");
    this.rows = data.instances;
  }
  list(): readonly ConnectorRecord[] {
    return this.rows;
  }
  get(id: string) {
    return this.rows.find((row) => row.id === id);
  }
  values(row: ConnectorRecord): Record<string, string> {
    return z
      .record(z.string())
      .parse(JSON.parse(this.codec.decrypt(row.sealedValues)));
  }
  save(
    row: Omit<ConnectorRecord, "sealedValues">,
    values: Record<string, string>,
  ) {
    return this.write((rows) => [
      ...rows.filter((item) => item.id !== row.id),
      { ...row, sealedValues: this.codec.encrypt(JSON.stringify(values)) },
    ]);
  }
  remove(id: string) {
    return this.write((rows) => rows.filter((row) => row.id !== id));
  }
  private write(
    update: (rows: readonly ConnectorRecord[]) => readonly ConnectorRecord[],
  ) {
    const operation = this.queue.then(async () => {
      const instances = update(this.rows);
      await writeJson(this.file, { version: 1, instances });
      this.rows = instances;
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
}
