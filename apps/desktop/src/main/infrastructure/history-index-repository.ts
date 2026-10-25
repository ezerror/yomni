import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import type { Conversation } from "@anypal/contracts";
import { redactHistory } from "../services/history-redaction";

export interface HistoryIndexPage {
  indexed: boolean;
  generation: string;
  hits: { sessionId: string; messageId: string }[];
  nextOffset: number | null;
}

/** Derived search data only. JSON conversations remain authoritative. */
export class HistoryIndexRepository {
  private readonly db: Database.Database;
  constructor(path: string) {
    this.db = new Database(path);
    this.db.pragma("secure_delete = ON");
    this.db.pragma("journal_mode = DELETE");
    this.db.pragma("foreign_keys = ON");
    this.db.pragma("busy_timeout = 1000");
    const version = this.db.pragma("user_version", { simple: true });
    if (version !== 0 && version !== 1 && version !== 2)
      throw new Error("Unsupported history index version");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, hash TEXT NOT NULL, updatedAt TEXT NOT NULL DEFAULT '');
      CREATE TABLE IF NOT EXISTS messages(
        id INTEGER PRIMARY KEY, sessionId TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        projectId TEXT NOT NULL, messageId TEXT NOT NULL, position INTEGER NOT NULL, updatedAt TEXT NOT NULL, text TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS messages_session ON messages(sessionId);
      CREATE INDEX IF NOT EXISTS messages_project ON messages(projectId);
      CREATE VIRTUAL TABLE IF NOT EXISTS history_fts USING fts5(text, content='messages', content_rowid='id', tokenize='trigram case_sensitive 1');
      CREATE TRIGGER IF NOT EXISTS history_insert AFTER INSERT ON messages BEGIN INSERT INTO history_fts(rowid,text) VALUES(new.id,new.text); END;
      CREATE TRIGGER IF NOT EXISTS history_delete AFTER DELETE ON messages BEGIN INSERT INTO history_fts(history_fts,rowid,text) VALUES('delete',old.id,old.text); END;
      CREATE TABLE IF NOT EXISTS revision(value INTEGER NOT NULL, epoch TEXT NOT NULL);
      INSERT INTO revision SELECT 0,lower(hex(randomblob(16))) WHERE NOT EXISTS(SELECT 1 FROM revision);
      INSERT INTO history_fts(history_fts,rank) VALUES('secure-delete',1);

    `);
    const columns = this.db.prepare("PRAGMA table_info(sessions)").all() as {
      name: string;
    }[];
    if (!columns.some((column) => column.name === "updatedAt")) {
      this.db.transaction(() => {
        this.db.exec(
          "ALTER TABLE sessions ADD COLUMN updatedAt TEXT NOT NULL DEFAULT ''",
        );
        this.db.exec(
          "UPDATE sessions SET updatedAt=COALESCE((SELECT MAX(updatedAt) FROM messages WHERE sessionId=sessions.id),'')",
        );
      })();
    }
    this.db.pragma("user_version = 2");
  }
  update(conversation: Conversation): void {
    if (conversation.deletedAt) return this.remove(conversation.id);
    const rows = conversation.messages.flatMap((message, position) =>
      ["user", "assistant", "tool"].includes(message.role)
        ? [
            {
              messageId: message.id,
              position,
              text: redactHistory(message.content).toLowerCase(),
            },
          ]
        : [],
    );
    const hash = createHash("sha256")
      .update(
        JSON.stringify([conversation.projectId, conversation.updatedAt, rows]),
      )
      .digest("hex");
    if (
      (
        this.db
          .prepare("SELECT hash FROM sessions WHERE id=?")
          .get(conversation.id) as { hash: string } | undefined
      )?.hash === hash
    )
      return;
    this.db.transaction(() => {
      this.db
        .prepare(
          "INSERT INTO sessions(id,hash,updatedAt) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET hash=excluded.hash,updatedAt=excluded.updatedAt",
        )
        .run(conversation.id, hash, conversation.updatedAt);
      const existing = this.db
        .prepare(
          "SELECT id,messageId,position,text,projectId,updatedAt FROM messages WHERE sessionId=?",
        )
        .all(conversation.id) as {
        id: number;
        messageId: string;
        position: number;
        text: string;
        projectId: string;
        updatedAt: string;
      }[];
      const byId = new Map(existing.map((row) => [row.messageId, row]));
      const remaining = new Set(rows.map((row) => row.messageId));
      const remove = this.db.prepare("DELETE FROM messages WHERE id=?");
      for (const row of existing)
        if (!remaining.has(row.messageId)) remove.run(row.id);
      const insert = this.db.prepare(
        "INSERT INTO messages(sessionId,projectId,messageId,position,updatedAt,text) VALUES(?,?,?,?,?,?)",
      );
      const metadata = this.db.prepare(
        "UPDATE messages SET projectId=?,position=? WHERE id=?",
      );
      for (const row of rows) {
        const old = byId.get(row.messageId);
        if (old && old.text === row.text) {
          if (
            old.projectId !== conversation.projectId ||
            old.position !== row.position
          )
            metadata.run(conversation.projectId, row.position, old.id);
        } else {
          if (old) remove.run(old.id);
          insert.run(
            conversation.id,
            conversation.projectId,
            row.messageId,
            row.position,
            conversation.updatedAt,
            row.text,
          );
        }
      }
      this.db.exec("UPDATE revision SET value=value+1");
    })();
  }
  remove(id: string): void {
    this.db.transaction(() => {
      if (this.db.prepare("DELETE FROM sessions WHERE id=?").run(id).changes)
        this.db.exec("UPDATE revision SET value=value+1");
    })();
  }
  prune(ids: readonly string[]): void {
    const current = new Set(ids);
    this.db.transaction(() => {
      for (const row of this.db.prepare("SELECT id FROM sessions").all() as {
        id: string;
      }[])
        if (!current.has(row.id)) this.remove(row.id);
    })();
  }
  search(project: string, query: string, offset = 0): HistoryIndexPage {
    if (
      !query ||
      query.length > 200 ||
      !Number.isSafeInteger(offset) ||
      offset < 0
    )
      throw new Error("Invalid history search");
    const text = query.toLowerCase();
    const indexed = Array.from(text).length >= 3 && !text.includes("\0");
    const hits = this.db
      .prepare(
        `SELECT m.sessionId,m.messageId FROM messages m JOIN sessions s ON s.id=m.sessionId ${indexed ? "JOIN history_fts ON history_fts.rowid=m.id" : ""}
      WHERE m.projectId=? AND ${indexed ? "history_fts MATCH ? AND" : ""} instr(m.text,?)>0
      ORDER BY s.updatedAt DESC,m.sessionId DESC,m.position DESC LIMIT 13 OFFSET ?`,
      )
      .all(
        ...(indexed
          ? [project, `"${text.replaceAll('"', '""')}"`, text, offset]
          : [project, text, offset]),
      ) as HistoryIndexPage["hits"];
    const revision = this.db
      .prepare("SELECT value,epoch FROM revision")
      .get() as { value: number; epoch: string };
    return {
      indexed,
      generation: `${revision.epoch}:${revision.value}`,
      hits: hits.slice(0, 12),
      nextOffset: hits.length > 12 ? offset + 12 : null,
    };
  }
  close(): void {
    this.db.close();
  }
}
