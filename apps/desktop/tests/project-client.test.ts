import { describe, expect, it } from "vitest";
import type { ProjectCatalogEvent, ServiceHandle } from "@yomni/contracts";
import { ProjectClient } from "../../../tools/test-fixtures/project-client";

const snapshot = (revision: number, name: string): ProjectCatalogEvent => ({
  revision,
  snapshot: {
    activeId: "project",
    items: [
      {
        id: "project",
        name,
        path: "/work",
        resourceId: "workspace",
        source: "local",
      },
    ],
  },
});
function fixture(initial = snapshot(0, "Work")) {
  let current = initial;
  const queue: unknown[] = [];
  let wake: (() => void) | undefined;
  let pendingSnapshot: (() => Promise<unknown>) | undefined;
  const catalog: ServiceHandle = {
    apiVersion: 1,
    call: async () =>
      pendingSnapshot ? pendingSnapshot() : structuredClone(current),
    async *stream() {},
    async *subscribe(_event, scope) {
      const abort = () => wake?.();
      scope?.signal?.addEventListener("abort", abort, { once: true });
      try {
        while (!scope?.signal?.aborted) {
          if (!queue.length)
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
          if (scope?.signal?.aborted) return;
          while (queue.length) yield queue.shift();
        }
      } finally {
        scope?.signal?.removeEventListener("abort", abort);
      }
    },
  };
  const operations: ServiceHandle = {
    apiVersion: 1,
    call: async (_method, input) => {
      current = snapshot(
        current.revision + 1,
        (input as { name: string }).name,
      );
    },
    async *stream() {},
    async *subscribe() {},
  };
  return {
    catalog,
    operations,
    emit(event: ProjectCatalogEvent) {
      current = event;
      queue.push(event);
      wake?.();
    },
    delaySnapshot(pending: () => Promise<unknown>) {
      pendingSnapshot = pending;
    },
  };
}

describe("project service read projection", () => {
  it("revokes cached reads on disconnect and preserves listeners for a new owner", async () => {
    const first = fixture();
    const client = new ProjectClient();
    expect(client.isConnected()).toBe(false);
    const changes: string[] = [];
    client.onChanged((event) => {
      changes.push(event.snapshot.items[0]?.name ?? "");
    });
    await client.connect(first.catalog, first.operations);
    expect(client.isConnected()).toBe(true);
    await client.disconnect();
    expect(client.isConnected()).toBe(false);
    expect(client.snapshot()).toEqual({ activeId: "", items: [] });
    expect(() => client.get("project")).toThrow("catalog unavailable");
    const next = fixture(snapshot(0, "Replacement"));
    await client.connect(next.catalog, next.operations);
    expect(client.isConnected()).toBe(true);
    expect(changes).toEqual(["Work", "Replacement"]);
    expect(client.get("project").name).toBe("Replacement");
    await client.close();
  });

  it("does not clear a replacement connection after an older disconnect completes", async () => {
    const first = fixture();
    const next = fixture(snapshot(0, "Replacement"));
    const client = new ProjectClient();
    await client.connect(first.catalog, first.operations);
    const oldDisconnect = client.disconnect();
    const connecting = client.connect(next.catalog, next.operations);
    await Promise.all([oldDisconnect, connecting]);
    expect(client.get("project").name).toBe("Replacement");
    await client.close();
  });
  it("keeps only the most recent connection requested in the same turn", async () => {
    const old = fixture(snapshot(0, "Old owner"));
    const next = fixture(snapshot(0, "New owner"));
    const client = new ProjectClient();
    const previous = client.connect(old.catalog, old.operations);
    const rejected = expect(previous).rejects.toThrow("superseded");
    await client.connect(next.catalog, next.operations);
    await rejected;
    expect(client.get("project").name).toBe("New owner");
    await client.close();
  });
  it("connects using only handles and refreshes after a public write", async () => {
    const source = fixture();
    const client = new ProjectClient();
    await client.connect(source.catalog, source.operations);
    expect(client.get("project").name).toBe("Work");
    await client.rename("project", "Renamed");
    expect(client.get("project").name).toBe("Renamed");
    const copy = client.snapshot();
    expect(copy).not.toBe(client.snapshot());
    await client.close();
    await expect(client.rename("project", "After close")).rejects.toThrow(
      "unavailable",
    );
  });

  it("does not replace a newer event with a delayed snapshot", async () => {
    const source = fixture();
    const client = new ProjectClient();
    await client.connect(source.catalog, source.operations);
    let release: ((value: unknown) => void) | undefined;
    source.delaySnapshot(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const writing = client.rename("project", "Older response");
    await Promise.resolve();
    source.emit(snapshot(3, "Newer event"));
    await Promise.resolve();
    await Promise.resolve();
    release?.(snapshot(1, "Older response"));
    await writing;
    expect(client.get("project").name).toBe("Newer event");
    await client.close();
  });

  it("keeps a new connection alive when a previous bootstrap completes late", async () => {
    const old = fixture();
    let release: ((value: unknown) => void) | undefined;
    old.delaySnapshot(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const client = new ProjectClient();
    const connecting = client.connect(old.catalog, old.operations);
    const rejected = expect(connecting).rejects.toThrow();
    // Let the first connection reach its pending snapshot before reconnecting.
    await Promise.resolve();
    await Promise.resolve();
    const next = fixture(snapshot(0, "New owner"));
    await client.connect(next.catalog, next.operations);
    release?.(snapshot(9, "Old owner"));
    await rejected;
    expect(client.get("project").name).toBe("New owner");
    await client.rename("project", "Still active");
    expect(client.get("project").name).toBe("Still active");
    await client.close();
  });
});
