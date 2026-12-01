import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import type {
  AgentConnection,
  AgentConnectionInput,
  AgentLaunchPreferences,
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
  async list(): Promise<AgentConnection[]> {
    const rows = await readJson<AgentConnection[]>(
      join(this.root, "connections.json"),
      [],
    );
    return Promise.all(
      rows.map(async (row) => {
        const inspection = await this.metadata(row.id);
        return inspection ? { ...row, inspection } : row;
      }),
    );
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
      const { inspection: _inspection, ...configuration } =
        input as AgentConnection;
      const item = {
        ...configuration,
        id: input.id ?? randomUUID(),
        updatedAt: new Date().toISOString(),
      };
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
  saveMetadata(id: string, value: ConnectionInspection) {
    return writeJson(join(this.root, "metadata", `${id}.json`), value);
  }
  agentLaunchPreferences(fallback: AgentLaunchPreferences) {
    return readJson(join(this.root, "agent-launch.json"), fallback);
  }
  saveAgentLaunchPreferences(fallback: AgentLaunchPreferences, input: AgentLaunchPreferences) {
    return this.mutate(async () => {
      const latest = await this.agentLaunchPreferences(fallback);
      const revision = latest.revision ?? 0;
      if ((input.revision ?? 0) !== revision)
        throw new Error("Agent Launch settings have changed. Refresh and retry.");
      await writeJson(join(this.root, "agent-launch.json"), { ...input, revision: revision + 1 });
    });
  }
  private bindingPath(id: string, sessionId: string, workspace?: string) {
    const key = createHash("sha256")
      .update(JSON.stringify([this.caller(), sessionId, ...(workspace ? [workspace] : [])]))
      .digest("hex");
    return join(this.root, "threads", id, `${key}.json`);
  }
  loadBinding(id: string, sessionId: string, workspace?: string) {
    return readJson<ThreadBinding | undefined>(
      this.bindingPath(id, sessionId, workspace),
      undefined,
    );
  }
  saveBinding(id: string, sessionId: string, binding: ThreadBinding, workspace?: string) {
    return writeJson(this.bindingPath(id, sessionId, workspace), binding);
  }
  private mutate<T>(action: () => Promise<T>): Promise<T> {
    const result = this.writes.then(action);
    this.writes = result.catch(() => undefined);
    return result;
  }
}
