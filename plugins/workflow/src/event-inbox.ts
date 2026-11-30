import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export interface WorkflowEvent {
  eventId: string;
  name: string;
  timestamp: string;
  data: Record<string, unknown>;
  cursor?: string | null | undefined;
}
export interface WorkflowEventTrigger {
  id: string;
  workflowId: string;
  projectId: string;
  connectorId: string;
  name: string;
  arguments: Record<string, unknown>;
  paused: boolean;
  cursor: string | null;
  status: "waiting" | "active" | "paused" | "gap" | "unavailable";
  replayGap?: boolean;
}
export interface WorkflowEventReceipt {
  triggerId: string;
  workflowId: string;
  projectId: string;
  event: WorkflowEvent;
  status: "queued" | "running" | "completed" | "failed" | "interrupted";
  receivedAt: string;
  flowId?: string | undefined;
}
type WorkflowEventSummary = Pick<
  WorkflowEventTrigger,
  "id" | "workflowId" | "connectorId" | "name" | "paused" | "status"
> & {
  readonly latest?: Pick<WorkflowEventReceipt, "status" | "receivedAt">;
};
type State = {
  version: 1;
  triggers: WorkflowEventTrigger[];
  receipts: WorkflowEventReceipt[];
};

/** The event and its cursor are committed together before a runner can claim it. */
export class WorkflowEventInbox {
  private state: State = { version: 1, triggers: [], receipts: [] };
  private writes: Promise<unknown> = Promise.resolve();
  private readonly file: string;
  constructor(storage: string) {
    this.file = join(storage, "workflow-mcp-events.json");
  }
  async load() {
    try {
      const value = JSON.parse(await readFile(this.file, "utf8")) as State;
      if (
        value.version !== 1 ||
        !Array.isArray(value.triggers) ||
        !Array.isArray(value.receipts)
      )
        throw new Error("Invalid workflow event inbox.");
      this.state = value;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (this.state.receipts.some((receipt) => receipt.status === "running"))
      await this.change((state) => {
        for (const receipt of state.receipts)
          if (receipt.status === "running") receipt.status = "interrupted";
      });
  }
  list(projectId?: string) {
    return structuredClone(
      this.state.triggers.filter(
        (item) => projectId === undefined || item.projectId === projectId,
      ),
    );
  }
  receipts(projectId: string, workflowId: string) {
    return structuredClone(
      this.state.receipts.filter(
        (receipt) =>
          receipt.projectId === projectId && receipt.workflowId === workflowId,
      ),
    );
  }
  summaries(projectId: string): readonly WorkflowEventSummary[] {
    const triggers = this.state.triggers.filter(
      (trigger) => trigger.projectId === projectId,
    );
    if (!triggers.length) return [];
    const current = new Set(triggers.map((trigger) => trigger.id));
    const latest = new Map<
      string,
      NonNullable<WorkflowEventSummary["latest"]>
    >();
    for (let index = this.state.receipts.length - 1; index >= 0; index--) {
      const {
        projectId: owner,
        triggerId,
        status,
        receivedAt,
      } = this.state.receipts[index]!;
      if (
        owner !== projectId ||
        !current.has(triggerId) ||
        latest.has(triggerId)
      )
        continue;
      latest.set(triggerId, { status, receivedAt });
      if (latest.size === current.size) break;
    }
    return triggers.map(
      ({ id, workflowId, connectorId, name, paused, status }) => {
        const receipt = latest.get(id);
        return {
          id,
          workflowId,
          connectorId,
          name,
          paused,
          status,
          ...(receipt ? { latest: receipt } : {}),
        };
      },
    );
  }
  configure(
    input: Omit<
      WorkflowEventTrigger,
      "id" | "paused" | "cursor" | "status" | "replayGap"
    >,
  ) {
    return this.change((state) => {
      const previous = state.triggers.find(
        (item) =>
          item.workflowId === input.workflowId &&
          item.projectId === input.projectId,
      );
      if (
        previous &&
        previous.connectorId === input.connectorId &&
        previous.name === input.name &&
        canonicalJson(previous.arguments) === canonicalJson(input.arguments)
      )
        return previous;
      if (previous) this.detach(state, previous);
      const trigger: WorkflowEventTrigger = {
        ...input,
        id: randomUUID(),
        paused: false,
        cursor: null,
        status: "waiting",
      };
      state.triggers.push(trigger);
      return trigger;
    });
  }
  remove(projectId: string, workflowId: string) {
    return this.change((state) => {
      const trigger = state.triggers.find(
        (item) =>
          item.workflowId === workflowId && item.projectId === projectId,
      );
      if (trigger) this.detach(state, trigger);
    });
  }
  private detach(state: State, trigger: WorkflowEventTrigger) {
    state.triggers = state.triggers.filter((item) => item.id !== trigger.id);
    for (const receipt of state.receipts)
      if (receipt.triggerId === trigger.id && receipt.status === "queued")
        receipt.status = "interrupted";
  }
  setPaused(projectId: string, workflowId: string, paused: boolean) {
    return this.change((state) => {
      const trigger = state.triggers.find(
        (item) =>
          item.workflowId === workflowId && item.projectId === projectId,
      );
      if (!trigger)
        throw new Error("Choose a configured workflow event trigger.");
      if (trigger.paused !== paused) {
        trigger.paused = paused;
        trigger.cursor = null;
        trigger.status = paused ? "paused" : "waiting";
        delete trigger.replayGap;
      }
      return trigger;
    });
  }
  checkpoint(
    id: string,
    status: WorkflowEventTrigger["status"],
    cursor?: string | null,
  ) {
    return this.change((state) => {
      const trigger = state.triggers.find(
        (item) => item.id === id && !item.paused,
      );
      if (!trigger) return;
      trigger.status = status;
      if (status === "gap") trigger.replayGap = true;
      if (cursor !== undefined) trigger.cursor = cursor;
    });
  }
  receive(
    id: string,
    projectId: string,
    connectorId: string,
    event: WorkflowEvent,
  ) {
    return this.change((state) => {
      const trigger = state.triggers.find(
        (item) =>
          item.id === id &&
          !item.paused &&
          item.projectId === projectId &&
          item.connectorId === connectorId &&
          item.name === event.name,
      );
      if (!trigger) return false;
      if (event.cursor !== undefined) trigger.cursor = event.cursor;
      if (
        state.receipts.some(
          (item) =>
            item.triggerId === id && item.event.eventId === event.eventId,
        )
      )
        return false;
      state.receipts.push({
        triggerId: id,
        projectId,
        workflowId: trigger.workflowId,
        event,
        status: "queued",
        receivedAt: new Date().toISOString(),
      });
      return true;
    });
  }
  claim(id: string) {
    return this.change((state) => {
      const trigger = state.triggers.find(
        (item) => item.id === id && !item.paused,
      );
      if (
        !trigger ||
        state.receipts.some(
          (item) =>
            item.workflowId === trigger.workflowId &&
            item.projectId === trigger.projectId &&
            item.status === "running",
        )
      )
        return undefined;
      const receipt = state.receipts.find(
        (item) => item.triggerId === id && item.status === "queued",
      );
      if (receipt) receipt.status = "running";
      return receipt;
    });
  }
  finish(
    id: string,
    eventId: string,
    status: "completed" | "failed" | "interrupted",
    flowId?: string,
  ) {
    return this.change((state) => {
      const running = state.receipts.find(
        (item) =>
          item.triggerId === id &&
          item.event.eventId === eventId &&
          item.status === "running",
      );
      if (running) {
        running.status = status;
        if (flowId) running.flowId = flowId;
      }
    });
  }
  linkRun(id: string, eventId: string, flowId: string) {
    return this.change((state) => {
      const receipt = state.receipts.find(
        (item) =>
          item.triggerId === id &&
          item.event.eventId === eventId &&
          item.status === "running",
      );
      if (receipt) receipt.flowId = flowId;
    });
  }
  defer(id: string, eventId: string) {
    return this.change((state) => {
      const receipt = state.receipts.find(
        (item) =>
          item.triggerId === id &&
          item.event.eventId === eventId &&
          item.status === "running",
      );
      if (receipt) {
        const configured = state.triggers.some((trigger) => trigger.id === id);
        receipt.status = configured ? "queued" : "interrupted";
        if (configured) delete receipt.flowId;
      }
    });
  }
  retry(id: string, eventId: string) {
    return this.change((state) => {
      if (!state.triggers.some((item) => item.id === id)) return false;
      const receipt = state.receipts.find(
        (item) => item.triggerId === id && item.event.eventId === eventId,
      );
      if (receipt?.status !== "failed" && receipt?.status !== "interrupted")
        return false;
      receipt.status = "queued";
      return true;
    });
  }
  close() {
    return this.writes.then(() => {});
  }
  private change<T>(operation: (state: State) => T): Promise<T> {
    const write = this.writes.then(async () => {
      const state = structuredClone(this.state);
      const result = operation(state);
      const serialized = JSON.stringify(state);
      if (serialized !== JSON.stringify(this.state)) {
        await mkdir(dirname(this.file), { recursive: true });
        const temporary = this.file + "." + randomUUID() + ".tmp";
        try {
          await writeFile(temporary, serialized, { flag: "wx" });
          await rename(temporary, this.file);
          this.state = state;
        } finally {
          await rm(temporary, { force: true });
        }
      }
      return structuredClone(result);
    });
    this.writes = write.catch(() => {});
    return write;
  }
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([left], [right]) =>
            left < right ? -1 : left > right ? 1 : 0,
          ),
        )
      : item,
  );
}
