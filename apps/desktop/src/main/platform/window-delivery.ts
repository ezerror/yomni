import { randomUUID } from "node:crypto";
import type { WebContents } from "electron";
import type { PlatformWindowDelivery } from "@yomni/contracts/platform-window";

/** Opaque request/ack transport for an actual application window. */
export class WindowDelivery {
  private readonly destinations = new Map<
    WebContents,
    { requests: Set<() => void>; close(): void }
  >();
  private readonly pending = new Map<
    string,
    { sender: WebContents; finish(result: unknown): void }
  >();
  request(
    sender: WebContents,
    source: string,
    topic: string,
    payload: unknown,
    signal: AbortSignal,
  ): Promise<unknown> {
    signal.throwIfAborted();
    if (sender.isDestroyed()) throw new Error("Application window closed");
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      let settled = false;
      let destination = this.destinations.get(sender);
      if (!destination) {
        const requests = new Set<() => void>();
        destination = {
          requests,
          close: () => {
            for (const cancel of [...requests]) cancel();
          },
        };
        this.destinations.set(sender, destination);
        sender.once("destroyed", destination.close);
      }
      const group = destination;
      const cleanup = () => {
        this.pending.delete(id);
        group.requests.delete(closed);
        if (!group.requests.size) {
          sender.removeListener("destroyed", group.close);
          this.destinations.delete(sender);
        }
        signal.removeEventListener("abort", aborted);
      };
      const finish = (result: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(result);
      };
      const fail = (reason: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(reason);
      };
      const closed = () => fail(new Error("Application window closed"));
      const aborted = () =>
        fail(signal.reason ?? new Error("Window delivery cancelled"));
      this.pending.set(id, { sender, finish });
      group.requests.add(closed);
      signal.addEventListener("abort", aborted, { once: true });
      const message: PlatformWindowDelivery = { id, source, topic, payload };
      try {
        signal.throwIfAborted();
        sender.send("yomni.application.delivery", message);
      } catch (error) {
        fail(error);
      }
    });
  }
  respond(sender: WebContents, id: string, result: unknown): void {
    const delivery = this.pending.get(id);
    if (delivery?.sender === sender) delivery.finish(result);
  }
}
