import { isDeepStrictEqual } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import { readdir, rm, unlink } from "node:fs/promises";
import { join } from "node:path";
import type {
  AgentConnection,
  AgentConnectionInput,
  AgentLaunchPreferences,
  ConnectionInspection,
} from "@yomni/contracts";
import { readJson, writeJson } from "./atomic-json";
import type { ThreadBinding } from "./adapter";
import { matchesNativeHome } from "./native-session-home";
import { assertThreadBinding, readThreadBinding, writeThreadBinding } from "./thread-binding";

function inspectionMetadata({ resetOffer: _offer, ...metadata }: ConnectionInspection) {
  return metadata;
}

// Inspection facts have their own lifecycle. Older writes could accidentally
// copy another connection's transient inspection into connections.json.
function configuration({ inspection: _ignored, ...row }: AgentConnection) {
  return row;
}

export class ConnectionStore {
  private writes: Promise<unknown> = Promise.resolve();
  constructor(
    readonly root: string,
    private readonly caller: () => string = () => "",
  ) {}
  flush(): Promise<unknown> {
    return this.writes;
  }
  visibleModels?: (row: AgentConnection) => ConnectionInspection["models"] | undefined;
  private saveRows(rows: AgentConnection[]) {
    return writeJson(join(this.root, "connections.json"), rows.map(configuration));
  }
  async list(project = true): Promise<AgentConnection[]> {
    const rows = await readJson<AgentConnection[]>(
      join(this.root, "connections.json"),
      [],
    );
    return Promise.all(
      rows.map(configuration).map(async (row) => {
        const inspection = await this.metadata(row.id);
        const models = project && inspection?.connected ? this.visibleModels?.(row) : undefined;
        if (!inspection || !models?.length) return inspection ? { ...row, inspection } : row;
        const ids = models.map(model => model.id);
        return { ...row, inspection: { ...inspection, models }, availableModels: ids,
          ...(row.launchManaged && { models: ids }) };
      }),
    );
  }
  async get(id: string, project = true) {
    const item = (await this.list(project)).find((c) => c.id === id);
    if (!item) throw new Error("Connection not found");
    return item;
  }
  ensureSystemCodex(executable: string, model: string): Promise<AgentConnection> {
    return this.mutate(async () => {
      const rows = await this.list(false);
      const existing = rows.filter(({ adapterId, authentication }) => adapterId === "codex" && authentication === "cli");
      if (existing.length) {
        const enabled = existing.filter((row) => row.enabled && row.models.length);
        const connection = enabled.find((row) => row.models.includes(model)) ?? enabled[0];
        if (!connection) throw new Error("Enable the local Codex connection before resuming in chat.");
        return connection;
      }
      const created: AgentConnection = {
        id: randomUUID(), name: "Codex", adapterId: "codex", authentication: "cli", executable,
        enabled: true, models: [model], updatedAt: new Date().toISOString(),
      };
      await this.saveRows([...rows, created]);
      return created;
    });
  }
  async syncLaunchConnection(
    previous: AgentConnection | undefined,
    connection: AgentConnection,
    info: ConnectionInspection | undefined,
    revision: number,
  ) {
    return this.mutate(async () => {
      const rows = await this.list(false);
      const preferences = await readJson<{ revision?: number }>(join(this.root, "agent-launch.json"), {});
      if ((preferences.revision ?? 0) !== revision) return false;
      if (previous && !rows.some(row => row.id === previous.id && row.updatedAt === previous.updatedAt)) return false;
      if (!previous && rows.some(row => row.adapterId === connection.adapterId &&
          row.authentication === "cli" && (row.executable === connection.executable || row.launchManaged))) return false;
      return this.applyListing(rows, connection, info);
    });
  }
  private async applyListing(rows: AgentConnection[], connection: AgentConnection, info?: ConnectionInspection) {
    const metadata = info && inspectionMetadata(info);
    const models = info?.connected && info.account.state === "connected" ? info.models.map(model => model.id) : [];
    const current = rows.find(row => row.id === connection.id);
    if (current && isDeepStrictEqual(current.inspection, metadata) &&
        (!connection.launchManaged || current.executable === connection.executable && isDeepStrictEqual(current.models, models))) return false;
    if (metadata) await this.saveMetadata(connection.id, metadata);
    else await rm(join(this.root, "metadata", `${connection.id}.json`), { force: true });
    if (connection.launchManaged) {
      await this.saveRows([
        ...rows.filter(row => row.id !== connection.id),
        { ...connection, models, availableModels: models, updatedAt: new Date().toISOString() },
      ]);
    }
    return true;
  }
  save(input: AgentConnectionInput): Promise<AgentConnection> {
    return this.mutate(async () => {
      const rows = await this.list(false);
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
      await this.saveRows([
        ...rows.filter((c) => c.id !== item.id),
        item,
      ]);
      return item;
    });
  }
  remove(id: string) {
    return this.mutate(async () => {
      await this.saveRows((await this.list(false)).filter((c) => c.id !== id));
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
  saveInspection(expected: AgentConnection, value: ConnectionInspection, projected = false) {
    return this.mutate(async () => {
      const rows = await this.list(projected);
      const current = rows.find(row => row.id === expected.id);
      if (!current || !isDeepStrictEqual(configuration(expected), configuration(current)))
        throw new Error("CLI connection changed. Refresh the model list.");
      // Only a complete discovery can replace a managed menu. A model-options
      // probe can contain just the selected entry.
      if (expected.launchManaged && !projected) await this.applyListing(rows, current, value);
      else await this.saveMetadata(expected.id, value);
    });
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
    return readThreadBinding(this.bindingPath(id, sessionId, workspace));
  }
  saveBinding(id: string, sessionId: string, binding: ThreadBinding, workspace?: string) {
    const path = this.bindingPath(id, sessionId, workspace);
    return this.mutate(() => writeThreadBinding(path, binding));
  }
  private conversationBindingPath(id: string, session: string, project?: string) {
    const key = createHash("sha256").update(JSON.stringify([project, session])).digest("hex");
    return join(this.root, "conversation-threads", id, `${key}.json`);
  }
  loadConversationBinding(id: string, session: string, project?: string) {
    return readThreadBinding(this.conversationBindingPath(id, session, project));
  }
  saveConversationBinding(id: string, session: string, project: string | undefined, binding: ThreadBinding) {
    const path = this.conversationBindingPath(id, session, project);
    return this.mutate(() => writeThreadBinding(path, binding));
  }
  restoreUnsent(
    id: string, session: string,
    target: { shared: true; project: string | undefined } | { shared: false; workspace: string | undefined },
    pending: ThreadBinding, previous?: ThreadBinding,
  ) {
    const path = target.shared
      ? this.conversationBindingPath(id, session, target.project)
      : this.bindingPath(id, session, target.workspace);
    return this.mutate(async () => {
      // A newer writer or an acknowledged turn owns its checkpoint. Match
      // the complete on-disk record, including the run and its history.
      const current = await readThreadBinding(path);
      if (!current?.pending || current.pendingTurnId ||
          !isDeepStrictEqual(current, JSON.parse(JSON.stringify(pending)))) return;
      if (previous !== undefined) {
        assertThreadBinding(previous);
        await writeJson(path, previous);
      } else await unlink(path);
    });
  }
  async findLegacyConversationBinding(id: string, messageIds: ReadonlySet<string>) {
    if (!messageIds.size) return undefined;
    const directory = join(this.root, "threads", id);
    const files = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return [];
    });
    let match: ThreadBinding | undefined;
    for (const file of files) {
      if (!file.isFile() || !/^[0-9a-f]{64}\.json$/.test(file.name)) continue;
      const candidate = await readThreadBinding(join(directory, file.name), messageIds);
      if (!candidate) continue;
      if (match && (!isDeepStrictEqual({ ...match, nativeRoot: undefined }, { ...candidate, nativeRoot: undefined }) ||
          !matchesNativeHome(match.nativeRoot, candidate.nativeRoot) ||
          !matchesNativeHome(candidate.nativeRoot, match.nativeRoot)))
        throw new Error("Several Codex sessions match this history. Continue in Chat first.");
      match = candidate;
    }
    return match;
  }
  private mutate<T>(action: () => Promise<T>): Promise<T> {
    const result = this.writes.then(action);
    this.writes = result.catch(() => undefined);
    return result;
  }
}
