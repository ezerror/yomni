import { setTimeout as delay } from "node:timers/promises";
import type { ServiceHandle } from "@yomni/contracts/plugin";
import type {
  ConnectorEventSource,
  ConnectorEventStream,
  ConnectorEventType,
} from "@yomni/contracts";
import {
  WorkflowEventInbox,
  type WorkflowEventReceipt,
  type WorkflowEventTrigger,
} from "./event-inbox";

interface Ports {
  readonly signal: AbortSignal;
  connector(): ServiceHandle | undefined;
  workflowExists(projectId: string, workflowId: string): boolean;
  run(
    receipt: WorkflowEventReceipt,
    sourceSignal: AbortSignal,
    executionSignal: AbortSignal,
  ): Promise<{ flowId: string; success: boolean } | undefined>;
  changed(): void;
}

/** Connects approved sources to the existing workflow owner and runner. */
export class WorkflowEventTriggers {
  readonly inbox: WorkflowEventInbox;
  private readonly listening = new Map<string, AbortController>();
  private readonly drains = new Map<string, Promise<void>>();
  private readonly leases = new Map<string, AbortSignal>();
  private readonly pending = new Set<Promise<unknown>>();
  private readonly closed = new AbortController();
  constructor(
    storage: string,
    private readonly ports: Ports,
  ) {
    this.inbox = new WorkflowEventInbox(storage);
  }
  async initialize() {
    await this.inbox.load();
    this.reconcile();
  }
  async sources(projectId: string, signal: AbortSignal) {
    const connector = this.ports.connector();
    return connector
      ? ((await connector.call(
          "sources",
          {},
          { projectId, signal },
        )) as readonly ConnectorEventSource[])
      : [];
  }
  async types(projectId: string, connectorId: string, signal: AbortSignal) {
    const connector = this.ports.connector();
    if (!connector)
      throw new Error(
        "Enable the Connectors plugin to configure workflow events.",
      );
    return (await connector.call(
      "list",
      { id: connectorId },
      { projectId, signal },
    )) as readonly ConnectorEventType[];
  }
  async configure(
    input: Parameters<WorkflowEventInbox["configure"]>[0],
    signal: AbortSignal,
  ) {
    const connector = this.ports.connector();
    if (!connector)
      throw new Error(
        "Enable the Connectors plugin to configure workflow events.",
      );
    await connector.call(
      "validate",
      {
        id: input.connectorId,
        name: input.name,
        arguments: input.arguments,
      },
      { projectId: input.projectId, signal },
    );
    signal.throwIfAborted();
    await this.inbox.configure(input);
    this.reconcile();
  }
  async pause(projectId: string, workflowId: string, paused: boolean) {
    await this.inbox.setPaused(projectId, workflowId, paused);
    this.reconcile();
  }
  async remove(projectId: string, workflowId: string) {
    await this.inbox.remove(projectId, workflowId);
    this.reconcile();
  }
  async retry(projectId: string, workflowId: string, eventId: string) {
    const trigger = this.inbox
      .list(projectId)
      .find((item) => item.workflowId === workflowId);
    if (!trigger || !(await this.inbox.retry(trigger.id, eventId)))
      throw new Error(
        "Choose an interrupted or failed event execution to retry.",
      );
    this.reconcile();
    const lease = this.leases.get(trigger.id);
    if (lease && !lease.aborted && !trigger.paused) this.drain(trigger, lease);
  }
  private track(operation: Promise<unknown>) {
    this.pending.add(operation);
    void operation
      .catch((error) => {
        if (!this.closed.signal.aborted && !this.ports.signal.aborted)
          console.warn("Workflow events could not persist an update", error);
      })
      .finally(() => this.pending.delete(operation));
  }
  reconcile() {
    if (this.closed.signal.aborted || this.ports.signal.aborted) return;
    const enabled = this.inbox
      .list()
      .filter(
        (trigger) =>
          !trigger.paused &&
          this.ports.workflowExists(trigger.projectId, trigger.workflowId),
      );
    const ids = new Set(enabled.map(({ id }) => id));
    for (const [id, controller] of this.listening) {
      if (!ids.has(id)) {
        controller.abort();
        this.listening.delete(id);
      }
    }
    for (const trigger of enabled) {
      if (!this.listening.has(trigger.id)) {
        const controller = new AbortController();
        this.listening.set(trigger.id, controller);
        const signal = AbortSignal.any([
          controller.signal,
          this.closed.signal,
          this.ports.signal,
        ]);
        this.track(
          this.listen(trigger, signal).finally(() => {
            if (this.listening.get(trigger.id) === controller)
              this.listening.delete(trigger.id);
          }),
        );
      }
    }
    this.ports.changed();
  }

  private async listen(trigger: WorkflowEventTrigger, signal: AbortSignal) {
    let connected = false;
    let backoff = 750;
    while (!signal.aborted) {
      let stream: ConnectorEventStream | undefined;
      const current = this.inbox
        .list(trigger.projectId)
        .find(({ id }) => id === trigger.id);
      if (!current || current.paused) return;
      try {
        const connector = this.ports.connector();
        if (!connector) throw new Error("The event connector is unavailable.");
        stream = (await connector.call(
          "stream",
          {
            id: current.connectorId,
            name: current.name,
            arguments: current.arguments,
            cursor: current.cursor,
            lifetime: signal,
          },
          { projectId: current.projectId, signal },
        )) as ConnectorEventStream;
        for await (const frame of stream.frames) {
          signal.throwIfAborted();
          stream.signal.throwIfAborted();
          if (frame.kind === "active") {
            connected = true;
            await this.inbox.checkpoint(
              current.id,
              frame.truncated ? "gap" : "active",
              frame.cursor,
            );
            this.drain(current, stream.signal);
          } else if (frame.kind === "event") {
            backoff = 750;
            await this.inbox.receive(
              current.id,
              current.projectId,
              current.connectorId,
              frame.event,
            );
            this.drain(current, stream.signal);
          } else if (frame.kind === "heartbeat") {
            backoff = 750;
            await this.inbox.checkpoint(current.id, "active", frame.cursor);
            this.drain(current, stream.signal);
          } else if (frame.kind === "terminated") {
            break;
          }
          if (frame.kind !== "heartbeat") this.ports.changed();
        }
      } catch {
        // A new stream rechecks configured credentials and starts from the committed position.
      } finally {
        stream?.close();
        if (this.leases.get(trigger.id) === stream?.signal)
          this.leases.delete(trigger.id);
      }
      if (signal.aborted) break;
      const latest = this.inbox
        .list(trigger.projectId)
        .find(({ id }) => id === trigger.id);
      await this.inbox.checkpoint(
        trigger.id,
        connected && latest?.cursor === null ? "gap" : "unavailable",
      );
      this.ports.changed();
      await delay(backoff + Math.random() * 500, undefined, {
        signal,
        ref: false,
      }).catch(() => {});
      backoff = Math.min(backoff * 2, 30_000);
    }
  }

  private drain(trigger: WorkflowEventTrigger, lease: AbortSignal) {
    this.leases.set(trigger.id, lease);
    if (this.drains.has(trigger.id)) return;
    const operation = (async () => {
      for (;;) {
        const signal = this.leases.get(trigger.id);
        if (
          !signal ||
          signal.aborted ||
          !this.ports.workflowExists(trigger.projectId, trigger.workflowId)
        )
          return;
        if (
          !this.inbox
            .receipts(trigger.projectId, trigger.workflowId)
            .some(
              (receipt) =>
                receipt.triggerId === trigger.id && receipt.status === "queued",
            )
        )
          return;
        const sources = await this.sources(trigger.projectId, signal).catch(
          () => [],
        );
        if (
          signal.aborted ||
          !sources.some(({ id }) => id === trigger.connectorId)
        )
          return;
        const receipt = await this.inbox.claim(trigger.id);
        if (!receipt) return;
        try {
          const executionSignal = AbortSignal.any([
            this.closed.signal,
            this.ports.signal,
          ]);
          const result = await this.ports.run(receipt, signal, executionSignal);
          if (!result) {
            await this.inbox.defer(trigger.id, receipt.event.eventId);
            await delay(500, undefined, { signal, ref: false }).catch(() => {});
            continue;
          }
          const status = result.success
            ? "completed"
            : executionSignal.aborted
              ? "interrupted"
              : "failed";
          await this.inbox.finish(
            trigger.id,
            receipt.event.eventId,
            status,
            result.flowId,
          );
        } catch {
          await this.inbox.finish(
            trigger.id,
            receipt.event.eventId,
            this.closed.signal.aborted || this.ports.signal.aborted
              ? "interrupted"
              : "failed",
          );
        } finally {
          this.ports.changed();
        }
      }
    })().finally(() => {
      this.drains.delete(trigger.id);
      const current = this.leases.get(trigger.id);
      if (current && !current.aborted && current !== lease)
        this.drain(trigger, current);
    });
    this.drains.set(trigger.id, operation);
    this.track(operation);
  }
  async close() {
    this.closed.abort();
    for (const controller of this.listening.values()) controller.abort();
    await Promise.allSettled([...this.pending]);
    await this.inbox.close();
  }
}
