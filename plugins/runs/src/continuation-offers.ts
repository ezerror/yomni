import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export type Target = { sessionId: string; projectId?: string | undefined };
export type Interruption = Target & { runId: string; startedAt: string };
export type Offer = {
  runId: string;
  witness: string;
  state: "pending" | "refused" | "unconfirmed" | "busy" | "hidden";
};
export type Reservation = Target & { operation: string };
type Row = {
  run: string;
  witness: string;
  state: "pending" | "refused" | "unconfirmed" | "dismissed" | "completed";
  active: string | null;
};

function scope(target: Target) {
  return createHash("sha256").update(JSON.stringify([target.projectId, target.sessionId])).digest("hex");
}

// One head and at most one active operation per conversation. Keep a dismissed
// head as a fence against a late shutdown callback. Never store a prompt here.
export class ContinuationOffers {
  private initialized = false;
  constructor(private readonly open: () => DatabaseSync) {}

  private get db() {
    const db = this.open();
    if (!this.initialized) {
      db.exec(`CREATE TABLE IF NOT EXISTS continuations (
        scope TEXT PRIMARY KEY, run TEXT NOT NULL, started INTEGER NOT NULL,
        state TEXT NOT NULL, witness TEXT NOT NULL, active TEXT, active_run TEXT
      ) WITHOUT ROWID;`);
      this.initialized = true;
    }
    return db;
  }

  private row(target: Target) {
    return this.db.prepare("SELECT run, witness, state, active FROM continuations WHERE scope = ?")
      .get(scope(target)) as Row | undefined;
  }

  /** Called once when the owning run provider activates, before it serves calls. */
  recover() {
    this.db.prepare(`UPDATE continuations SET
      state = CASE WHEN active_run = run AND state NOT IN ('dismissed','completed')
        THEN 'unconfirmed' ELSE state END,
      active = NULL, active_run = NULL, witness = lower(hex(randomblob(16)))
      WHERE active IS NOT NULL`).run();
  }

  observe(marker: Interruption): Offer {
    const at = Date.parse(marker.startedAt);
    if (!Number.isFinite(at)) throw new Error("The interrupted turn has no start time.");
    this.db.prepare(`INSERT INTO continuations(scope, run, started, state, witness)
      VALUES (?, ?, ?, 'pending', ?)
      ON CONFLICT(scope) DO UPDATE SET run = excluded.run, started = excluded.started,
        state = 'pending', witness = excluded.witness
      WHERE excluded.run <> continuations.run AND excluded.started > continuations.started`)
      .run(scope(marker), marker.runId, at, randomUUID());
    const row = this.row(marker)!;
    if (row.run !== marker.runId || row.state === "dismissed" || row.state === "completed")
      return { runId: marker.runId, state: "hidden", witness: "" };
    return { runId: row.run, witness: row.witness, state: row.active ? "busy" : row.state };
  }

  begin(marker: Interruption): Reservation | undefined {
    const offer = this.observe(marker);
    if (offer.state === "hidden" || offer.state === "busy") return;
    const operation = randomUUID();
    const changed = this.db.prepare(`UPDATE continuations SET active = ?, active_run = run
      WHERE scope = ? AND run = ? AND witness = ? AND active IS NULL
        AND state IN ('pending','refused','unconfirmed')`)
      .run(operation, scope(marker), marker.runId, offer.witness);
    if (changed.changes) return { sessionId: marker.sessionId, projectId: marker.projectId, operation };
  }

  settle(reservation: Reservation, result: "pending" | "refused" | "unconfirmed" | "completed") {
    // A newer interruption can arrive while the first start is awaiting its
    // receipt. Release the operation without replacing that newer head.
    // A retry refused before dispatch says nothing about an older lost reply.
    // Keep the dismissal warning until a continuation is actually confirmed.
    return this.db.prepare(`UPDATE continuations SET
      state = CASE WHEN active_run = run AND state NOT IN ('dismissed','completed')
        AND (state <> 'unconfirmed' OR ? = 'completed') THEN ? ELSE state END,
      witness = CASE WHEN active_run = run THEN ? ELSE witness END,
      active = NULL, active_run = NULL
      WHERE scope = ? AND active = ?`)
      .run(result, result, randomUUID(), scope(reservation), reservation.operation).changes === 1;
  }

  witness(target: Target) {
    if (!this.initialized) return;
    const row = this.row(target);
    if (row && !row.active && row.state !== "dismissed" && row.state !== "completed") return row.witness;
  }

  supersede(target: Target, witness: string) {
    return this.db.prepare(`UPDATE continuations SET state = 'completed', witness = ?
      WHERE scope = ? AND witness = ? AND active IS NULL`).run(randomUUID(), scope(target), witness).changes === 1;
  }

  dismiss(items: readonly (Target & Pick<Offer, "runId" | "witness">)[]) {
    const abandoned: { runId: string; unconfirmed: boolean }[] = [];
    let count = 0;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const item of items) {
        const row = this.row(item);
        if (!row || row.run !== item.runId || row.witness !== item.witness ||
            row.state === "dismissed" || row.state === "completed") continue;
        this.db.prepare("UPDATE continuations SET state = 'dismissed', witness = ? WHERE scope = ?")
          .run(randomUUID(), scope(item));
        count++;
        if (!row.active) abandoned.push({ runId: row.run, unconfirmed: row.state === "unconfirmed" });
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return { count, abandoned };
  }
}
