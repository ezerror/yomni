import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  OrchestrationAction,
  OrchestrationSnapshot,
} from "../shared/orchestration.ts";
import {
  applyOrchestrationAction,
  requiredText,
} from "./orchestration-state.ts";

interface Scope {
  projectId: string;
  sessionId: string;
}
type Observer = (projectId: string, sessionId: string) => void;

// Sorting object keys makes the receipt independent of the sender's JSON encoder.
function actionFingerprint(action: OrchestrationAction) {
  const payload = JSON.stringify(action, (_key, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, (value as Record<string, unknown>)[key]]),
        )
      : value,
  );
  return createHash("sha256").update(payload).digest("hex");
}

export class OrchestrationStore {
  private readonly directory: string;
  private database?: DatabaseSync;
  private readonly listeners = new Set<Observer>();

  constructor(storagePath: string) {
    this.directory = storagePath;
  }

  async load(): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    if (this.database) return;
    const db = new DatabaseSync(join(this.directory, "orchestration.sqlite"));
    try {
      db.exec(`
        PRAGMA busy_timeout=5000;
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS scopes (
          project TEXT NOT NULL, session TEXT NOT NULL, state TEXT NOT NULL,
          PRIMARY KEY(project, session)
        );
        CREATE TABLE IF NOT EXISTS receipts (
          project TEXT NOT NULL, session TEXT NOT NULL, request TEXT NOT NULL, fingerprint TEXT NOT NULL,
          PRIMARY KEY(project, session, request)
        );
        CREATE TABLE IF NOT EXISTS attempt_ids (id TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS workers (
          project TEXT NOT NULL, session TEXT NOT NULL, dispatch TEXT NOT NULL,
          worker_project TEXT NOT NULL, worker_session TEXT NOT NULL, peer TEXT NOT NULL, active INTEGER NOT NULL,
          PRIMARY KEY(project, session, dispatch)
        );
        CREATE UNIQUE INDEX IF NOT EXISTS active_worker ON workers(worker_project, worker_session, peer) WHERE active=1;
        CREATE INDEX IF NOT EXISTS worker_lookup ON workers(worker_project, worker_session, peer);
      `);
      this.database = db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  close(): void {
    this.database?.close();
    this.database = undefined;
    this.listeners.clear();
  }

  private get db(): DatabaseSync {
    if (!this.database) throw new Error("Open the orchestration store first.");
    return this.database;
  }

  subscribe(listener: Observer): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  listScopes(): Scope[] {
    return this.db
      .prepare("SELECT project, session FROM scopes ORDER BY rowid")
      .all()
      .map((row) => ({
        projectId: String(row.project),
        sessionId: String(row.session),
      }));
  }

  snapshot(projectId: string, sessionId: string): OrchestrationSnapshot {
    requiredText(projectId, "project");
    requiredText(sessionId, "coordinator session");
    const row = this.db
      .prepare("SELECT state FROM scopes WHERE project=? AND session=?")
      .get(projectId, sessionId);
    return row
      ? JSON.parse(String(row.state))
      : {
          projectId,
          sessionId,
          revision: 0,
          runs: [],
          tasks: [],
          dispatches: [],
          messages: [],
          gates: [],
        };
  }

  findDispatchBySession(
    projectId: string,
    workerSessionId: string,
    peerId = "",
  ) {
    const row = this.db
      .prepare(
        `
      SELECT project, session, dispatch FROM workers WHERE worker_project=? AND worker_session=? AND peer=?
      ORDER BY active DESC, rowid DESC LIMIT 1
    `,
      )
      .get(projectId, workerSessionId, peerId);
    if (!row) return undefined;
    const scope = {
      projectId: String(row.project),
      sessionId: String(row.session),
    };
    const snapshot = this.snapshot(scope.projectId, scope.sessionId);
    const dispatch = snapshot.dispatches.find(
      (item) => item.id === row.dispatch,
    )!;
    const task = snapshot.tasks.find((item) => item.id === dispatch.taskId)!;
    return { ...scope, dispatch, task };
  }

  // BEGIN IMMEDIATE serializes other windows/processes before we read their durable state.
  // There is no await between the write lock and COMMIT or ROLLBACK.
  async mutate(
    projectId: string,
    sessionId: string,
    action: OrchestrationAction,
  ): Promise<OrchestrationSnapshot> {
    const db = this.db;
    db.exec("BEGIN IMMEDIATE");
    let state: OrchestrationSnapshot;
    let changed = false;
    try {
      state = this.snapshot(projectId, sessionId);
      const request =
        action.requestId === undefined
          ? undefined
          : requiredText(action.requestId, "request ID");
      const fingerprint =
        request === undefined ? undefined : actionFingerprint(action);
      const receipt =
        request === undefined
          ? undefined
          : db
              .prepare(
                "SELECT fingerprint FROM receipts WHERE project=? AND session=? AND request=?",
              )
              .get(projectId, sessionId, request);
      if (receipt) {
        if (receipt.fingerprint !== fingerprint)
          throw new Error("This request ID was used for another operation.");
      } else {
        const before = JSON.stringify(state);
        applyOrchestrationAction(state, action, Date.now());
        changed = before !== JSON.stringify(state);
        if (changed) {
          // Execution receipts and remote stop/inspection calls address a dispatch across all sessions.
          if (action.type === "start" || action.type === "retry") {
            const id = state.dispatches.at(-1)!.id;
            if (
              db
                .prepare("INSERT OR IGNORE INTO attempt_ids(id) VALUES(?)")
                .run(id).changes !== 1
            )
              throw new Error("This dispatch ID is already assigned.");
          }
          this.updateWorkerBinding(state, action);
          state.revision++;
          db.prepare(
            `
            INSERT INTO scopes(project,session,state) VALUES(?,?,?)
            ON CONFLICT(project,session) DO UPDATE SET state=excluded.state
          `,
          ).run(projectId, sessionId, JSON.stringify(state));
        }
        if (request !== undefined) {
          db.prepare(
            "INSERT INTO receipts(project,session,request,fingerprint) VALUES(?,?,?,?)",
          ).run(projectId, sessionId, request, fingerprint!);
        }
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    if (changed)
      for (const notify of this.listeners) {
        try {
          notify(projectId, sessionId);
        } catch {
          /* The transaction is already durable. */
        }
      }
    return state;
  }

  private updateWorkerBinding(
    state: OrchestrationSnapshot,
    action: OrchestrationAction,
  ) {
    if (action.type === "report") {
      this.db
        .prepare(
          "UPDATE workers SET active=0 WHERE project=? AND session=? AND dispatch=?",
        )
        .run(state.projectId, state.sessionId, action.dispatchId);
      return;
    }
    if (action.type !== "bind") return;
    const dispatch = state.dispatches.find(
      (row) => row.id === action.dispatchId,
    )!;
    if (!dispatch.binding?.sessionId) return;
    const project = dispatch.binding.projectId ?? state.projectId;
    const session = dispatch.binding.sessionId;
    const peer = dispatch.target.peerId ?? "";
    const other = this.db
      .prepare(
        `
      SELECT 1 FROM workers WHERE active=1 AND worker_project=? AND worker_session=? AND peer=?
      AND NOT (project=? AND session=? AND dispatch=?)
    `,
      )
      .get(
        project,
        session,
        peer,
        state.projectId,
        state.sessionId,
        dispatch.id,
      );
    if (other)
      throw new Error("Another dispatch already owns this worker session.");
    this.db
      .prepare(
        `
      INSERT INTO workers(project,session,dispatch,worker_project,worker_session,peer,active) VALUES(?,?,?,?,?,?,1)
      ON CONFLICT(project,session,dispatch) DO UPDATE SET worker_project=excluded.worker_project,
        worker_session=excluded.worker_session, peer=excluded.peer, active=1
    `,
      )
      .run(
        state.projectId,
        state.sessionId,
        dispatch.id,
        project,
        session,
        peer,
      );
  }
}
