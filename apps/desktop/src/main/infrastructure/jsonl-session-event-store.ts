import { appendFile, mkdir, readFile, rm } from "node:fs/promises";
import { readJson, writeJson } from "./atomic-json";
import { join } from "node:path";
import type { SessionEvent, SessionId } from "@anypal/contracts";
import type { SessionEventStore } from "@anypal/agent-host";

export class JsonlSessionEventStore implements SessionEventStore {
  private readonly queues = new Map<SessionId, Promise<void>>();
  constructor(private readonly rootPath: string) {}

  async list(sessionId: SessionId): Promise<readonly SessionEvent[]> {
    return this.serialize(sessionId, async () => {
      if (await this.deleted(sessionId)) return [];
      try {
        const content = await readFile(this.pathFor(sessionId), "utf8");
        return content
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as SessionEvent);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
      }
    });
  }

  async append(event: SessionEvent): Promise<void> {
    return this.serialize(event.sessionId, async () => {
      if (await this.deleted(event.sessionId))
        throw new Error("Session event history was deleted");
      await mkdir(this.rootPath, { recursive: true });
      await appendFile(
        this.pathFor(event.sessionId),
        `${JSON.stringify(event)}\n`,
        "utf8",
      );
    });
  }

  erase(sessionId: SessionId): Promise<void> {
    return this.serialize(sessionId, async () => {
      // Persist revocation before unlink, so late appends and restarts cannot recreate history.
      await writeJson(`${this.pathFor(sessionId)}.deleted`, true);
      await rm(this.pathFor(sessionId), { force: true });
    });
  }

  private deleted(sessionId: SessionId): Promise<boolean> {
    return readJson(`${this.pathFor(sessionId)}.deleted`, false);
  }

  private serialize<T>(id: SessionId, operation: () => Promise<T>): Promise<T> {
    const result = (this.queues.get(id) ?? Promise.resolve()).then(operation);
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(id, settled);
    void settled.then(() => {
      if (this.queues.get(id) === settled) this.queues.delete(id);
    });
    return result;
  }

  private pathFor(sessionId: SessionId): string {
    if (!/^[0-9a-f-]{36}$/i.test(sessionId)) throw new Error("无效的对话 ID");
    return join(this.rootPath, `${sessionId}.jsonl`);
  }
}
