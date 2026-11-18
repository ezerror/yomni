import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import type {
  AgentConnection,
  AgentConnectionInput,
  ConnectionInspection,
} from "@yomni/contracts";
import { readJson, writeJson } from "./atomic-json";
import type { ThreadBinding } from "./adapter";

export class ConnectionStore {
  private writes: Promise<unknown> = Promise.resolve();
  constructor(
    readonly root: string,
    private readonly caller: () => string = () => "",
  ) {}
  flush(): Promise<unknown> {
    return this.writes;
  }
  list() {
    return readJson<AgentConnection[]>(join(this.root, "connections.json"), []);
  }
  async get(id: string) {
    const item = (await this.list()).find((c) => c.id === id);
    if (!item) throw new Error("Connection not found");
    return item;
  }
  save(input: AgentConnectionInput): Promise<AgentConnection> {
    return this.mutate(async () => {
      const rows = await this.list();
      if (input.id && !rows.some((c) => c.id === input.id))
        throw new Error("Connection not found");
      const existing = rows.find((c) => c.id === input.id);
      if (
        existing &&
        (existing.adapterId !== input.adapterId ||
          JSON.stringify(existing.launchArgs ?? []) !==
            JSON.stringify(input.launchArgs ?? []) ||
          existing.authentication !== input.authentication)
      )
        throw new Error(
          "Create a new connection to change executable or account ownership",
        );
      const item = {
        ...input,
        id: input.id ?? randomUUID(),
        updatedAt: new Date().toISOString(),
      };
      if (existing && existing.executable !== item.executable)
        await this.clearMetadata(item.id);
      await writeJson(join(this.root, "connections.json"), [
        ...rows.filter((c) => c.id !== item.id),
        item,
      ]);
      return item;
    });
  }
  remove(id: string) {
    return this.mutate(async () => {
      await writeJson(
        join(this.root, "connections.json"),
        (await this.list()).filter((c) => c.id !== id),
      );
    });
  }
  metadata(id: string) {
    return readJson<ConnectionInspection | undefined>(
      join(this.root, "metadata", `${id}.json`),
      undefined,
    );
  }
  clearMetadata(id: string) {
    return writeJson(join(this.root, "metadata", `${id}.json`), null);
  }
  saveMetadata(id: string, value: ConnectionInspection) {
    return writeJson(join(this.root, "metadata", `${id}.json`), value);
  }
  loadBinding(id: string, sessionId: string) {
    const key = createHash("sha256")
      .update(JSON.stringify([this.caller(), sessionId]))
      .digest("hex");
    return readJson<ThreadBinding | undefined>(
      join(this.root, "threads", id, `${key}.json`),
      undefined,
    );
  }
  saveBinding(id: string, sessionId: string, binding: ThreadBinding) {
    const key = createHash("sha256")
      .update(JSON.stringify([this.caller(), sessionId]))
      .digest("hex");
    return writeJson(join(this.root, "threads", id, `${key}.json`), binding);
  }
  private mutate<T>(action: () => Promise<T>): Promise<T> {
    const result = this.writes.then(action);
    this.writes = result.catch(() => undefined);
    return result;
  }
}
