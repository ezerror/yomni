import { EventEmitter, on } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import type {
  PluginCatalogEntry,
  PluginContext,
  ServiceCallScope,
} from "@yomni/contracts";
import { ExecutorCatalog } from "../src/owner";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
function source(id: string): PluginCatalogEntry {
  return {
    manifest: {
      id,
      name: id,
      version: "1",
      apiVersion: 1,
      permissions: [],
      provides: {
        [id + ".source"]: { contract: "yomni.executors.source", apiVersion: 1 },
      },
    },
    enabled: true,
    available: true,
    demandable: true,
    generation: 1,
    state: "active",
    grantedPermissions: [],
  };
}
function fixture(initial: PluginCatalogEntry[]) {
  let rows = initial;
  const controller = new AbortController();
  cleanup.push(() => controller.abort());
  const directory = new EventEmitter();
  const sources = new Map<string, EventEmitter>();
  const events = (id: string) => {
    if (!sources.has(id)) sources.set(id, new EventEmitter());
    return sources.get(id)!;
  };
  const select = vi.fn(async (_alias, binding, _scope) => ({
    subscribe: (event: string, scope: ServiceCallScope) =>
      on(events(binding.provider), event, { signal: scope.signal }),
  }));
  const owner = new ExecutorCatalog({
    signal: controller.signal,
    catalog: {
      list: () => rows,
      changes: (signal: AbortSignal) => on(directory, "changed", { signal }),
    },
    selectService: select,
  } as unknown as PluginContext);
  const changed = vi.fn();
  return {
    owner,
    controller,
    directory,
    select,
    changed,
    events,
    update: async (next = rows) => {
      rows = next;
      directory.emit("changed", 1);
      await settle();
    },
  };
}

it("observes only executor sources and ignores unrelated catalog epochs", async () => {
  const relevant = source("example.agents");
  const unrelated = {
    ...source("example.other"),
    manifest: {
      ...source("example.other").manifest,
      provides: {
        "example.other.source": {
          contract: "example.unrelated",
          apiVersion: 1,
        },
      },
    },
  };
  const f = fixture([relevant, unrelated]);
  const signal = new AbortController().signal;
  cleanup.push(
    f.owner.subscribe(f.changed, { projectId: "a", sessionId: "s", signal }),
  );
  await settle();
  expect(f.directory.listenerCount("changed")).toBe(1);
  expect(f.select).toHaveBeenCalledTimes(1);
  expect(f.select.mock.calls[0]![2]).toMatchObject({
    projectId: "a",
    sessionId: "s",
  });
  f.events("example.other").emit("changed", {});
  await f.update([relevant, { ...unrelated, generation: 99, enabled: false }]);
  expect(f.changed).not.toHaveBeenCalled();
  expect(f.select).toHaveBeenCalledTimes(1);
  f.events("example.agents").emit("changed", {});
  await settle();
  expect(f.changed).toHaveBeenCalledTimes(1);
});

it("reconnects installed, enabled, replaced and recovered sources and drops stale listeners", async () => {
  const f = fixture([]);
  cleanup.push(f.owner.subscribe(f.changed, {}));
  const row = source("example.agents");
  await f.update([row]);
  expect(f.changed).toHaveBeenCalledTimes(1);
  expect(f.events(row.manifest.id).listenerCount("changed")).toBe(1);

  await f.update([
    { ...row, enabled: false, available: false, demandable: false },
  ]);
  expect(f.changed).toHaveBeenCalledTimes(2);
  expect(f.events(row.manifest.id).listenerCount("changed")).toBe(0);
  f.events(row.manifest.id).emit("changed", {});
  await settle();
  expect(f.changed).toHaveBeenCalledTimes(2);
  await f.update([row]);
  expect(f.events(row.manifest.id).listenerCount("changed")).toBe(1);

  const replacement = {
    ...row,
    generation: 2,
    manifest: { ...row.manifest, version: "2" },
  };
  await f.update([replacement]);
  expect(f.changed).toHaveBeenCalledTimes(4);
  expect(f.select).toHaveBeenCalledTimes(3);
  expect(f.events(row.manifest.id).listenerCount("changed")).toBe(1);
  await f.update([
    { ...replacement, state: "error", available: false, demandable: false },
  ]);
  expect(f.changed).toHaveBeenCalledTimes(5);
  expect(f.events(row.manifest.id).listenerCount("changed")).toBe(0);
  await f.update([{ ...replacement, generation: 3 }]);
  expect(f.changed).toHaveBeenCalledTimes(6);
  expect(f.events(row.manifest.id).listenerCount("changed")).toBe(1);
  await f.update([]);
  expect(f.changed).toHaveBeenCalledTimes(7);
  expect(f.events(row.manifest.id).listenerCount("changed")).toBe(0);
});

it.each(["unsubscribe", "caller", "owner"])(
  "releases directory and source subscriptions on %s closure",
  async (reason) => {
    const row = source("example.agents");
    const f = fixture([row]);
    const caller = new AbortController();
    const close = f.owner.subscribe(f.changed, { signal: caller.signal });
    cleanup.push(close);
    await settle();
    expect(f.events(row.manifest.id).listenerCount("changed")).toBe(1);
    if (reason === "unsubscribe") close();
    else if (reason === "caller") caller.abort();
    else f.controller.abort();
    await settle();
    expect(f.directory.listenerCount("changed")).toBe(0);
    expect(f.events(row.manifest.id).listenerCount("changed")).toBe(0);
    await f.update();
    f.events(row.manifest.id).emit("changed", {});
    await settle();
    expect(f.changed).not.toHaveBeenCalled();
  },
);
