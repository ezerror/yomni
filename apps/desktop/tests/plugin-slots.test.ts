import { describe, expect, it, vi } from "vitest";
import type {
  PluginSlotContribution,
  PluginSlotSnapshot,
} from "@yomni/contracts";
import {
  KindRegistry,
  schema,
} from "../../../packages/plugin-host/src/slots/kind-registry";
import { SlotRegistry } from "../../../packages/plugin-host/src/slots/slot-registry";
import { SlotInstanceService } from "../../../packages/plugin-host/src/slots/slot-instance-service";
import { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";
import {
  resolveMenuInput,
  createSlotsApi,
} from "../../../packages/plugin-sdk/src/slots";

const context = { file: { relativePath: "docs/a.ts" } };
const contribution = (
  target: PluginSlotContribution["target"] = { slot: "files.menu", version: 1 },
): PluginSlotContribution => ({
  id: "review.inspect-entry",
  target,
  commands: ["review.inspect"],
  content: {
    title: "Inspect",
    command: "review.inspect",
    input: { path: { from: "context", path: "file.relativePath" } },
  },
});
function fixture() {
  const enabled = new Set(["files", "review"]);
  const available = (owner: string) => enabled.has(owner);
  const registry = new SlotRegistry(available);
  const commands = new CommandRegistry(available);
  const lifetime = new AbortController();
  const instances = new SlotInstanceService(registry, commands);
  const source = {
    key: "panel-a",
    owner: "files",
    context: {
      projectId: "a",
      sessionId: "s",
      workspacePath: "/a",
      runId: "ui",
      signal: lifetime.signal,
    },
    request: {
      id: "files.panel",
      sessionId: "s",
      locale: "en",
      resource: "source-ui-resource",
    },
  };
  registry.register(
    "files",
    [],
    [
      {
        id: "files.menu",
        version: 1,
        kind: { id: "yomni.ui.file.menu", version: 1 },
      },
    ],
    [],
  );
  commands.register(
    "review",
    [
      {
        id: "review.inspect",
        title: "Inspect",
        readOnly: true,
        requiredPermissions: [],
        inputSchema: { type: "object" },
        run: (input, execution) => ({
          input,
          workspace: execution.context.workspacePath,
          resource: execution.request.resource ?? null,
        }),
      },
    ],
    lifetime.signal,
  );
  const register = (value = contribution()) =>
    registry.register("review", [], [], [value]);
  const call = (input: Parameters<SlotInstanceService["call"]>[1]) =>
    instances.call(
      source,
      input,
      async () => "export default function Widget() {}",
    );
  const mount = async () =>
    (await call({ operation: "mount", slot: "files.menu", context })) as {
      id: string;
      snapshot: PluginSlotSnapshot;
    };
  return {
    registry,
    commands,
    instances,
    source,
    call,
    mount,
    register,
    enabled,
    lifetime,
  };
}

describe("kind contracts", () => {
  it("composes diamond contracts without prefix inference and permits new object fields", () => {
    const kinds = new KindRegistry();
    kinds.register("demo", [
      {
        id: "demo.base",
        version: 1,
        mode: "data",
        contextSchema: schema({ project: { type: "string" } }, ["project"]),
      },
      {
        id: "demo.left",
        version: 1,
        extends: [{ id: "demo.base", version: 1 }],
      },
      {
        id: "demo.right",
        version: 1,
        extends: [{ id: "demo.base", version: 1 }],
      },
      {
        id: "demo.child",
        version: 1,
        extends: [
          { id: "demo.left", version: 1 },
          { id: "demo.right", version: 1 },
        ],
        contextSchema: schema({ file: { type: "string" } }, ["file"]),
      },
      { id: "demo.base.other", version: 1, mode: "data" },
    ]);
    const kind = kinds.resolve({ id: "demo.child", version: 1 })!;
    expect(kind.context({ project: "p", file: "a" })).toBe(true);
    expect(kind.context({ project: "p", file: "a", extra: true })).toBe(false);
    expect(kind.ancestors.size).toBe(4);
    expect(
      kinds
        .resolve({ id: "demo.base.other", version: 1 })
        ?.ancestors.has("demo.base@1"),
    ).toBe(false);
  });
  it("rejects cycles, conflicting fields and modes atomically", () => {
    const kinds = new KindRegistry();
    expect(() =>
      kinds.register("demo", [
        { id: "demo.a", version: 1, extends: [{ id: "demo.b", version: 1 }] },
        { id: "demo.b", version: 1, extends: [{ id: "demo.a", version: 1 }] },
      ]),
    ).toThrow("Cyclic");
    expect(kinds.resolve({ id: "demo.a", version: 1 })).toBeUndefined();
    kinds.register("demo", [
      {
        id: "demo.a",
        version: 1,
        mode: "data",
        contextSchema: schema({ value: { type: "string" } }),
      },
    ]);
    expect(() =>
      kinds.register("demo", [
        {
          id: "demo.b",
          version: 1,
          extends: [{ id: "demo.a", version: 1 }],
          contextSchema: schema({ value: { type: "number" } }),
        },
      ]),
    ).toThrow("Conflicting");
    expect(() =>
      kinds.register("demo", [
        {
          id: "demo.ui",
          version: 1,
          mode: "ui",
          extends: [{ id: "demo.a", version: 1 }],
        },
      ]),
    ).toThrow("modes");
    expect(() =>
      kinds.register("other", [{ id: "yomni.ui.menu", version: 1 }]),
    ).toThrow("namespace");
  });
});

describe("unified slots", () => {
  it.each(["slot", "kind"])(
    "matches by %s and executes under the contributor identity in the bound workspace",
    async (mode) => {
      const f = fixture();
      f.register(
        contribution(
          mode === "slot"
            ? { slot: "files.menu", version: 1 }
            : { kind: "yomni.ui.menu", version: 1 },
        ),
      );
      const mounted = await f.mount(),
        item = mounted.snapshot.contributions[0]!;
      expect(mounted.snapshot.mode).toBe("data");
      expect(mounted.snapshot.contributions).toHaveLength(1);
      expect(
        await f.call({
          operation: "invoke",
          mount: mounted.id,
          handle: item.handle,
          command: "review.inspect",
          input: { path: "docs/a.ts" },
        }),
      ).toEqual({
        input: { path: "docs/a.ts" },
        workspace: "/a",
        resource: null,
      });
      await expect(
        f.call({
          operation: "invoke",
          mount: mounted.id,
          handle: item.handle,
          command: "review.private",
          input: {},
        }),
      ).rejects.toThrow("not admitted");
      f.lifetime.abort();
    },
  );
  it("allows direct public command references without a forwarding command, but never grants foreign private access", async () => {
    const f = fixture();
    f.commands.register(
      "files",
      [
        {
          id: "files.read",
          title: "Read",
          visibility: "public",
          readOnly: true,
          inputSchema: { type: "object" },
          requiredPermissions: [],
          run: () => "public file",
        },
        {
          id: "files.private",
          title: "Private",
          inputSchema: { type: "object" },
          requiredPermissions: [],
          run: () => "private file",
        },
      ],
      f.lifetime.signal,
    );
    f.register({
      ...contribution(),
      commands: ["files.read", "files.private"],
    });
    const mounted = await f.mount(),
      handle = mounted.snapshot.contributions[0]!.handle;
    expect(
      await f.call({
        operation: "invoke",
        mount: mounted.id,
        handle,
        command: "files.read",
        input: {},
      }),
    ).toBe("public file");
    await expect(
      f.call({
        operation: "invoke",
        mount: mounted.id,
        handle,
        command: "files.private",
        input: {},
      }),
    ).rejects.toThrow("unavailable");
    f.lifetime.abort();
  });
  it("keeps instance contexts separate and rejects old handles on update and dispose", async () => {
    const f = fixture();
    f.register();
    const a = await f.mount(),
      b = await f.mount();
    await f.call({
      operation: "update",
      mount: a.id,
      context: { file: { relativePath: "b.ts" } },
    });
    await expect(
      f.call({
        operation: "invoke",
        mount: a.id,
        handle: a.snapshot.contributions[0]!.handle,
        command: "review.inspect",
        input: {},
      }),
    ).rejects.toThrow("Stale");
    expect(
      (
        (await f.call({
          operation: "snapshot",
          mount: b.id,
        })) as PluginSlotSnapshot
      ).context,
    ).toEqual(context);
    await expect(
      f.instances.call(
        { ...f.source, key: "another-panel" },
        { operation: "snapshot", mount: b.id },
        async () => "",
      ),
    ).rejects.toThrow("unavailable");
    await f.call({ operation: "dispose", mount: a.id });
    await expect(
      f.call({ operation: "snapshot", mount: a.id }),
    ).rejects.toThrow("unavailable");
    f.lifetime.abort();
    await expect(
      f.call({ operation: "snapshot", mount: b.id }),
    ).rejects.toThrow();
  });
  it("removes disabled contributors and restores entries with new handles", async () => {
    const f = fixture();
    const remove = f.register();
    const mounted = await f.mount();
    f.enabled.delete("review");
    expect(
      (
        (await f.call({
          operation: "snapshot",
          mount: mounted.id,
        })) as PluginSlotSnapshot
      ).contributions,
    ).toEqual([]);
    f.enabled.add("review");
    const next = (await f.call({
      operation: "snapshot",
      mount: mounted.id,
    })) as PluginSlotSnapshot;
    expect(next.contributions[0]!.handle).not.toBe(
      mounted.snapshot.contributions[0]!.handle,
    );
    remove();
    expect(
      (
        (await f.call({
          operation: "snapshot",
          mount: mounted.id,
        })) as PluginSlotSnapshot
      ).contributions,
    ).toHaveLength(0);
    f.lifetime.abort();
  });
  it("keeps pending dependencies without blocking their provider and diagnoses invalid pending content", async () => {
    const f = fixture();
    f.registry.register(
      "review",
      [],
      [],
      [
        {
          id: "review.pending",
          target: { slot: "files.later", version: 1 },
          content: { wrong: true },
        },
      ],
    );
    f.registry.register(
      "files",
      [],
      [
        {
          id: "files.later",
          version: 1,
          kind: { id: "yomni.ui.file.menu", version: 1 },
        },
      ],
      [],
    );
    const result = f.registry.resolve("files", "files.later", context, "a");
    expect(result.matches).toHaveLength(0);
    expect(result.diagnostics).toHaveLength(1);
  });
  function registerWidget(f: ReturnType<typeof fixture>) {
    f.registry.register(
      "files",
      [],
      [
        {
          id: "files.widgets",
          version: 1,
          kind: { id: "yomni.ui.floating-widget", version: 1 },
        },
      ],
      [],
    );
    f.registry.register(
      "review",
      [],
      [],
      [
        {
          id: "review.ball",
          target: { slot: "files.widgets", version: 1 },
          content: {
            component: { module: "floating", export: "default" },
            props: { label: "Inspect" },
          },
        },
      ],
    );
  }
  it("consumes the opening UI module once and discards it on invalidation", async () => {
    for (const changed of [true, false]) {
      const f = fixture();
      registerWidget(f);
      const listeners = new Set<() => void>();
      const call = vi.fn(async (request: Parameters<typeof f.call>[0]) =>
        Object.freeze(await f.call(request.operation === "mount"
          ? { ...request, preload: true }
          : request)),
      );
      const api = createSlotsApi(call, (listener) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      }, async (source) => source, true);
      const mount = await api.mount({ slot: "files.widgets", context: {} });
      if (changed) for (const listener of listeners) listener();
      let load: Promise<unknown> | undefined;
      mount.subscribe(({ contributions }) => {
        load ??= mount.loadComponent!(contributions[0]!);
      });
      expect(await load).toContain("Widget");
      expect(call.mock.calls.filter(([r]) => r.operation === "module")).toHaveLength(changed ? 1 : 0);
      const snapshot = await mount.snapshot();
      await mount.loadComponent!(snapshot.contributions[0]!);
      expect(call.mock.calls.filter(([r]) => r.operation === "module")).toHaveLength(changed ? 2 : 1);
      await mount.dispose();
      expect(listeners.size).toBe(0);
      f.lifetime.abort();
    }
  });
  it("rechecks contributor availability before returning a requested opening module", async () => {
    const f = fixture();
    registerWidget(f);
    const result = await f.instances.call(f.source,
      { operation: "mount", preload: true, slot: "files.widgets", context: {} },
      async () => {
        f.enabled.delete("review");
        return "revoked";
      },
    );
    expect(result).not.toHaveProperty("initialModule");
    expect(result).toMatchObject({ snapshot: { contributions: [] } });
    f.lifetime.abort();
  });
  it("does not publish an opening module after its owner closes", async () => {
    const f = fixture();
    registerWidget(f);
    const loading = f.instances.call(f.source,
      { operation: "mount", preload: true, slot: "files.widgets", context: {} },
      async () => {
        f.lifetime.abort();
        return "late result";
      },
    );
    await expect(loading).rejects.toThrow();
  });
  it("preserves normal loading if the opening module is unavailable", async () => {
    const f = fixture();
    registerWidget(f);
    const opened = await f.instances.call(f.source,
      { operation: "mount", preload: true, slot: "files.widgets", context: {} },
      async () => { throw new Error("not yet available"); },
    ) as { id: string; snapshot: PluginSlotSnapshot };
    expect(opened).not.toHaveProperty("initialModule");
    await expect(f.call({
      operation: "module",
      mount: opened.id,
      handle: opened.snapshot.contributions[0]!.handle,
    })).resolves.toMatchObject({ export: "default" });
    f.lifetime.abort();
  });
  it("never reads an opening module for data contributions", async () => {
    const f = fixture();
    f.register();
    const read = vi.fn(async () => "unused");
    await f.instances.call(f.source,
      { operation: "mount", preload: true, slot: "files.menu", context },
      read,
    );
    expect(read).not.toHaveBeenCalled();
    f.lifetime.abort();
  });
  it("loads UI modules only from the contributing owner and rejects module loads for data slots", async () => {
    const f = fixture();
    f.register();
    const data = await f.mount();
    await expect(
      f.call({
        operation: "module",
        mount: data.id,
        handle: data.snapshot.contributions[0]!.handle,
      }),
    ).rejects.toThrow("Data");
    registerWidget(f);
    const ui = (await f.call({
      operation: "mount",
      slot: "files.widgets",
      context: {},
    })) as { id: string; snapshot: PluginSlotSnapshot };
    const loads: string[] = [];
    expect(
      await f.instances.call(
        f.source,
        {
          operation: "module",
          mount: ui.id,
          handle: ui.snapshot.contributions[0]!.handle,
        },
        async (owner, module) => {
          loads.push(`${owner}:${module}`);
          return "component source";
        },
      ),
    ).toEqual({ source: "component source", export: "default" });
    expect(loads).toEqual(["review:floating"]);
    f.lifetime.abort();
  });
  it("cancels running actions when the instance context changes", async () => {
    const f = fixture();
    let finish!: (value: string) => void;
    let signal!: AbortSignal;
    f.commands.register(
      "review",
      [
        {
          id: "review.slow",
          title: "Slow",
          inputSchema: { type: "object" },
          requiredPermissions: [],
          run: (_, execution) => {
            signal = execution.context.signal;
            return new Promise((resolve) => {
              finish = resolve;
            });
          },
        },
      ],
      f.lifetime.signal,
    );
    f.registry.register(
      "review",
      [],
      [],
      [
        {
          id: "review.slow-entry",
          target: { slot: "files.menu", version: 1 },
          content: { title: "Slow", command: "review.slow", input: {} },
          commands: ["review.slow"],
        },
      ],
    );
    const mounted = await f.mount();
    const pending = f.call({
      operation: "invoke",
      mount: mounted.id,
      handle: mounted.snapshot.contributions[0]!.handle,
      command: "review.slow",
      input: {},
    });
    const rejected = expect(pending).rejects.toMatchObject({
      code: "CANCELLED",
      message: "Slot context changed",
    });
    await f.call({
      operation: "update",
      mount: mounted.id,
      context: { file: { relativePath: "other.ts" } },
    });
    await rejected;
    expect(signal.aborted).toBe(true);
    finish("late");
    f.lifetime.abort();
  });
  it("settles a pending module read as cancellation when its mount is disposed", async () => {
    const f = fixture();
    f.registry.register(
      "files",
      [],
      [
        {
          id: "files.widgets",
          version: 1,
          kind: { id: "yomni.ui.floating-widget", version: 1 },
        },
      ],
      [],
    );
    f.registry.register(
      "review",
      [],
      [],
      [
        {
          id: "review.module",
          target: { slot: "files.widgets", version: 1 },
          content: {
            component: { module: "floating", export: "default" },
            props: {},
          },
        },
      ],
    );
    const mounted = (await f.call({
      operation: "mount",
      slot: "files.widgets",
      context: {},
    })) as { id: string; snapshot: PluginSlotSnapshot };
    let started!: () => void;
    const loading = new Promise<void>((resolve) => {
      started = resolve;
    });
    let finish!: (value: string) => void;
    const pending = f.instances.call(
      f.source,
      {
        operation: "module",
        mount: mounted.id,
        handle: mounted.snapshot.contributions[0]!.handle,
      },
      () => {
        started();
        return new Promise<string>((resolve) => {
          finish = resolve;
        });
      },
    );
    const rejected = expect(pending).rejects.toMatchObject({
      code: "CANCELLED",
      message: "Slot disposed",
    });
    await loading;
    await f.call({ operation: "dispose", mount: mounted.id });
    await rejected;
    finish("late module source");
    f.lifetime.abort();
  });
  it("adapts ordinary menu data and rejects prototype paths", () => {
    expect(
      resolveMenuInput(
        {
          path: { from: "context", path: "file.relativePath" },
          fixed: { from: "value", value: 3 },
        },
        context,
      ),
    ).toEqual({ path: "docs/a.ts", fixed: 3 });
    expect(() =>
      resolveMenuInput(
        { path: { from: "context", path: "file.constructor" } },
        context,
      ),
    ).toThrow();
  });
  it("uses the mount snapshot unless declarations changed before subscription", async () => {
    for (const changed of [false, true]) {
      const f = fixture();
      const listeners = new Set<() => void>();
      const call = vi.fn(f.call);
      const api = createSlotsApi(call, (listener) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      }, undefined, true);
      const opening = api.mount({ slot: "files.menu", context });
      const mount = await opening;
      if (changed) {
        f.register();
        for (const listener of listeners) listener();
      }
      const snapshots: PluginSlotSnapshot[] = [];
      mount.subscribe((value) => snapshots.push(value));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(call.mock.calls.filter(([input]) => input.operation === "snapshot")).toHaveLength(changed ? 1 : 0);
      expect(snapshots.at(-1)?.contributions).toHaveLength(changed ? 1 : 0);
      await mount.dispose();
      expect(listeners.size).toBe(0);
      f.lifetime.abort();
    }
  });
  it("subscribes through the shared client and cleans up subscriptions on disposal", async () => {
    const f = fixture();
    const listeners = new Set<() => void>();
    const api = createSlotsApi(f.call, (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    });
    const mount = await api.mount({ slot: "files.menu", context });
    const snapshots: PluginSlotSnapshot[] = [];
    mount.subscribe((value) => snapshots.push(value));
    f.register();
    for (const listener of listeners) listener();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(snapshots.at(-1)?.contributions).toHaveLength(1);
    let disposed = false;
    mount.onDispose(() => {
      disposed = true;
    });
    await mount.dispose();
    expect(listeners.size).toBe(0);
    expect(disposed).toBe(true);
    f.lifetime.abort();
  });
  it("the real SDK mount disposes late service results as AbortError while preserving provider failures", async () => {
    const f = fixture();
    f.register();
    let finish!: (value: unknown) => void;
    let reject!: (error: unknown) => void;
    const api = createSlotsApi(
      (request) =>
        request.operation === "service"
          ? new Promise((resolve, fail) => {
              finish = resolve;
              reject = fail;
            })
          : f.call(request),
      () => () => {},
    );
    for (const providerFailed of [false, true]) {
      const mount = await api.mount({ slot: "files.menu", context });
      const item = (await mount.snapshot()).contributions[0]!;
      const services = mount.services(item);
      const pending = services.call("data", "snapshot", {});
      const failure = new Error("Actual provider failure");
      const rejected = providerFailed
        ? expect(pending).rejects.toBe(failure)
        : expect(pending).rejects.toMatchObject({ name: "AbortError" });
      await mount.dispose();
      if (providerFailed) reject(failure);
      else finish({ revision: 1 });
      await rejected;
      await expect(services.call("data", "snapshot", {})).rejects.toMatchObject(
        {
          name: "AbortError",
        },
      );
      await mount.dispose();
    }
    f.lifetime.abort();
  });
});

it("proves vacancy only while neither direct nor kind contributors target a UI outlet", () => {
  const { registry } = fixture();
  const kind = "yomni.ui.floating-widget";
  const slot = "files.widgets";
  registry.register("files", [], [{ id: slot, version: 1, kind: { id: kind, version: 1 } }], []);
  expect(registry.emptyUiSlots("a")).toContain(slot);
  for (const target of [{ kind, version: 1 }, { slot, version: 1 }]) {
    const remove = registry.register("review", [], [], [{
      id: "review.ball", target,
      content: { component: { module: "floating", export: "default" }, props: { label: "Inspect" } },
    }]);
    expect(registry.emptyUiSlots("a")).not.toContain(slot);
    remove();
    expect(registry.emptyUiSlots("a")).toContain(slot);
  }
});
