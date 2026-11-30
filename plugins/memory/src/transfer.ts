import { createHash, randomUUID } from "node:crypto";
import type { TransferEngine } from "./engine.ts";
import type { Store } from "./store.ts";
import type { MemoryRow, TransferStatus, TransferView } from "./types.ts";

type ProjectChoice = TransferView["projects"][number];
type Preview = NonNullable<TransferView["preview"]>;
type Plan = { token: string; engine: TransferEngine; preview: Preview };
type Session = { view: TransferView; plan?: Plan };

const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const textFields = (row: MemoryRow) => [
  row.text,
  row.type,
  [...new Set(row.entities)].sort(),
];
const fingerprint = (row: MemoryRow) => digest([...textFields(row), row.date]);
const isFact = (row: MemoryRow) =>
  row.type === "world" || row.type === "experience";
const sameFact = (source: MemoryRow, target: MemoryRow) =>
  JSON.stringify(textFields(source)) === JSON.stringify(textFields(target)) &&
  (!source.date || source.date === target.date);
const canSubmit = (status: TransferStatus) =>
  ["ready", "failed", "pending"].includes(status);

/** Panel-only consent plus persisted destination receipts. Source records are read-only. */
export class MemoryTransfer {
  private readonly sessions = new Map<string, Session>();
  private committing = false;
  constructor(
    private readonly store: Store,
    private readonly engine: () => TransferEngine | undefined,
    private readonly projects: (
      signal: AbortSignal,
    ) => Promise<ProjectChoice[]>,
    private readonly visible: (project: string, document: string) => boolean,
  ) {}

  view(scope: string) {
    return this.sessions.get(scope)?.view;
  }

  close(scope: string) {
    this.sessions.delete(scope);
  }

  reset() {
    this.sessions.clear();
  }

  async open(scope: string, project: string, signal: AbortSignal) {
    const view: TransferView = {
      projects: [],
      source: "",
      target: project,
      offset: 0,
      total: 0,
      rows: [],
    };
    try {
      view.projects = await this.projects(signal);
      if (!view.projects.some(({ id }) => id === project))
        view.error = "projects";
    } catch {
      view.error = "projects";
    }
    this.sessions.set(scope, { view });
  }

  private async registered(
    project: string,
    source: string,
    target: string,
    signal: AbortSignal,
  ) {
    const projects = await this.projects(signal);
    if (
      source === target ||
      [project, source, target].some(
        (id) => !projects.some((entry) => entry.id === id),
      )
    )
      throw new Error("Choose two different registered projects");
    return projects;
  }

  async browse(
    scope: string,
    project: string,
    source: string,
    target: string,
    offset: number,
    signal: AbortSignal,
  ) {
    const session = this.sessions.get(scope);
    if (!session) return;
    const view: TransferView = {
      projects: session.view.projects,
      source,
      target,
      offset,
      total: 0,
      rows: [],
    };
    session.view = view;
    delete session.plan;
    try {
      view.projects = await this.registered(project, source, target, signal);
    } catch {
      view.error = "projects";
      return;
    }
    const engine = this.engine();
    try {
      if (!engine) throw new Error("Memory backend unavailable");
      const data = await engine.list(source, offset, signal);
      if (this.engine() !== engine) throw new Error("Memory backend changed");
      view.rows = data.rows.filter(
        (row) => isFact(row) && this.visible(source, row.document),
      );
      view.total = data.total;
    } catch {
      view.error = "backend";
    }
  }

  private destination(
    engine: TransferEngine,
    source: string,
    target: string,
    id: string,
  ) {
    return `copy-${digest([engine.backendId, source, target, id])}`;
  }

  private async status(
    engine: TransferEngine,
    target: string,
    document: string,
    row: MemoryRow,
    signal: AbortSignal,
  ): Promise<TransferStatus> {
    const receipt = this.store.transfers[document];
    const stored = await engine.transferDocument(target, document, signal);
    if (stored)
      return this.visible(target, document) &&
        stored.length === 1 &&
        sameFact(row, stored[0]!)
        ? "copied"
        : "conflict";
    if (
      receipt?.completed ||
      (receipt && receipt.fingerprint !== fingerprint(row))
    )
      return "conflict";
    if (receipt?.operation) {
      const operation = await engine.operation(
        target,
        receipt.operation,
        signal,
      );
      if (operation === "completed") return "conflict";
      if (!["failed", "cancelled", "not_found"].includes(operation))
        return "pending";
    }
    const matches = await engine.matchingFacts(target, row.text, signal);
    return matches.some(
      (item) => this.visible(target, item.document) && sameFact(row, item),
    )
      ? "duplicate"
      : "ready";
  }

  async preview(
    scope: string,
    project: string,
    ids: string[],
    signal: AbortSignal,
  ) {
    const session = this.sessions.get(scope);
    if (!session || !ids.length) return;
    const view = { ...session.view };
    const { source, target } = view;
    delete session.plan;
    delete view.preview;
    delete view.error;
    session.view = view;
    try {
      view.projects = await this.registered(project, source, target, signal);
    } catch {
      view.error = "projects";
      return;
    }
    const engine = this.engine();
    if (!engine) {
      view.error = "backend";
      return;
    }
    const rows = await Promise.all(
      ids.map(async (id) => {
        const fallback: MemoryRow = {
          id,
          text: "",
          document: "",
          date: "",
          type: "",
          entities: [],
        };
        let row = fallback;
        try {
          row = (await engine.fact(source, id, signal)) ?? fallback;
          if (
            row.id !== id ||
            !isFact(row) ||
            !this.visible(source, row.document)
          )
            return { row: fallback, status: "unavailable" as const };
          const status = await this.status(
            engine,
            target,
            this.destination(engine, source, target, id),
            row,
            signal,
          );
          return { row, status };
        } catch {
          return { row, status: "unavailable" as const };
        }
      }),
    );
    if (this.sessions.get(scope) !== session || session.view !== view) return;
    if (engine !== this.engine()) {
      view.error = "stale";
      return;
    }
    const preview = { id: randomUUID(), rows };
    view.preview = preview;
    session.plan = { token: preview.id, engine, preview };
  }

  async commit(
    scope: string,
    project: string,
    token: string,
    signal: AbortSignal,
  ) {
    const session = this.sessions.get(scope);
    if (!session) return;
    const plan = session.plan;
    if (
      !plan ||
      plan.token !== token ||
      plan.engine !== this.engine() ||
      this.committing
    ) {
      session.view.error = "stale";
      return;
    }
    this.committing = true;
    delete session.view.error;
    const { source, target } = session.view;
    try {
      const names = await this.registered(project, source, target, signal);
      const label = names.find(({ id }) => id === source)!.name;
      for (const item of plan.preview.rows) {
        if (!canSubmit(item.status)) continue;
        signal.throwIfAborted();
        if (
          this.engine() !== plan.engine ||
          this.sessions.get(scope) !== session ||
          session.plan !== plan
        ) {
          session.view.error = "stale";
          return;
        }
        const document = this.destination(
          plan.engine,
          source,
          target,
          item.row.id,
        );
        try {
          const row = await plan.engine.fact(source, item.row.id, signal);
          if (
            !row ||
            !this.visible(source, row.document) ||
            fingerprint(row) !== fingerprint(item.row)
          ) {
            item.status = "unavailable";
            continue;
          }
          item.status = await this.status(
            plan.engine,
            target,
            document,
            row,
            signal,
          );
          if (item.status === "ready") {
            await this.registered(project, source, target, signal);
            if (this.engine() !== plan.engine || session.plan !== plan)
              throw new Error("Memory transfer changed");
            this.store.transfers[document] = { fingerprint: fingerprint(row) };
            this.store.sources[document] ??= {
              id: document,
              project: target,
              session: "",
              label,
              timestamp: row.date || new Date().toISOString(),
              text: "",
              truncated: false,
              operation: "",
              state: "done",
              attempts: 0,
              nextAttempt: 0,
            };
            await this.store.save();
            signal.throwIfAborted();
            if (
              this.engine() !== plan.engine ||
              this.sessions.get(scope) !== session ||
              session.plan !== plan
            )
              throw new Error("Memory transfer changed");
            const operation = await plan.engine.importFact(
              source,
              target,
              document,
              row,
              signal,
            );
            this.store.transfers[document]!.operation = operation;
            await this.store.save();
            item.status = await this.status(
              plan.engine,
              target,
              document,
              row,
              signal,
            );
            if (item.status === "ready") item.status = "failed";
          }
          if (
            item.status === "copied" &&
            this.store.transfers[document] &&
            !this.store.transfers[document]!.completed
          ) {
            this.store.transfers[document]!.completed = true;
            await this.store.save();
          }
        } catch {
          item.status = "failed";
        }
      }
    } catch {
      session.view.error = "projects";
    } finally {
      this.committing = false;
    }
  }
}
