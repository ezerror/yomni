import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { RunId, StartedRun, StartRunInput } from "./domain";
import { ContinuationOffers } from "./continuation-offers";
import { HostError } from "./host-error";
import type { RunService } from "./run-service";

type Starts = Pick<RunService, "start" | "list">;
type Pending = { fingerprint: string; result: Promise<StartedRun> };

function digest(value: unknown) {
  // Request objects can be rebuilt with different property order by the bridge.
  const text = JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
      : item);
  return createHash("sha256").update(text).digest("hex");
}

function conflict() {
  return new HostError("CONFLICT", "run-submission", "This submission already identifies a different request.", false);
}

/** Only explicit send IDs participate. The durable reservation precedes start;
 * an interrupted reservation is evidence to look up, never permission to resend.
 * Do not retain message text, attachment names or local paths in this index. */
export class RunSubmissions {
  private db?: DatabaseSync;
  readonly offers = new ContinuationOffers(() => this.open());
  private active = new Map<string, Pending>();

  constructor(
    private readonly root: string,
    private readonly failed: (error: unknown, session: string) => void,
  ) {}

  private open() {
    if (this.db) return this.db;
    mkdirSync(this.root, { recursive: true });
    const db = new DatabaseSync(join(this.root, "run-submissions.sqlite"));
    try {
      db.exec(`PRAGMA busy_timeout = 500;
        CREATE TABLE IF NOT EXISTS submissions (
          identity TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, run TEXT
        ) WITHOUT ROWID;`);
      return this.db = db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  async start(caller: string, input: StartRunInput, runs: Starts): Promise<StartedRun> {
    if (!input.submissionId) return runs.start(input);
    const key = digest([caller, input.submissionId]);
    const fingerprint = digest(input);
    const previous = this.active.get(key);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw conflict();
      return previous.result;
    }
    const result = this.dispatch(key, fingerprint, input, runs);
    this.active.set(key, { fingerprint, result });
    try {
      return await result;
    } finally {
      this.active.delete(key);
    }
  }

  private async dispatch(key: string, fingerprint: string, input: StartRunInput, runs: Starts) {
    let db: DatabaseSync;
    let inserted: boolean;
    try {
      db = this.open();
      inserted = db.prepare(
        "INSERT INTO submissions(identity, fingerprint) VALUES (?, ?) ON CONFLICT(identity) DO NOTHING",
      ).run(key, fingerprint).changes === 1;
    } catch (error) {
      this.failed(error, input.sessionId);
      throw new HostError("INVALID_STATE", "run-submission-storage",
        "The message could not be recorded before starting.", true, error);
    }
    let receipt: StartedRun;
    if (inserted) {
      receipt = await runs.start(input);
    } else {
      const row = db.prepare("SELECT fingerprint, run FROM submissions WHERE identity = ?").get(key);
      if (row?.fingerprint !== fingerprint) throw conflict();
      if (typeof row.run === "string" && row.run) return { runId: row.run as RunId };
      // A host can go away after activation but before saving the receipt.
      const matches = (await runs.list()).filter(run =>
        run.sessionId === input.sessionId && run.projectId === input.projectId &&
        run.submissionId === input.submissionId);
      const run = matches[0];
      if (matches.length !== 1 || !run?.runId || !run.startMessageId || run.status === "starting")
        throw new HostError("INVALID_STATE", "run-submission",
          "Previous submission is unconfirmed. Reopen the conversation before sending again.", false);
      receipt = { runId: run.runId };
    }
    try {
      db.prepare("UPDATE submissions SET run = ? WHERE identity = ? AND run IS NULL").run(receipt.runId, key);
    } catch (error) {
      // A confirmed run is still running. The initial row already prevents
      // a second dispatch and can be reconciled from the run journal later.
      this.failed(error, input.sessionId);
    }
    return receipt;
  }

  close() {
    this.db?.close();
  }
}
