import { expect, it, vi } from "vitest";
import { PluginRuntime, ResourceLifetime } from "@yomni/plugin-host";
import { WORKSPACE_MODE_SLOT } from "@yomni/contracts";
import type {
  PluginContext,
  ServiceCallContext,
  ServiceHandle,
  SessionId,
} from "@yomni/contracts";
import { builtSource } from "../../../tools/test-fixtures/run-owner";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateDeclarations } from "../../../packages/plugin-host/src/declarations";

/** A clone-service channel double, including real asynchronous subscription cleanup. */
function workflowQuery(call: ServiceHandle["call"] = async () => null) {
  const subscribers = new Map<string, Set<(value: unknown) => void>>();
  let listeners = 0;
  const handle: ServiceHandle = {
    apiVersion: 1,
    call,
    async *stream() {
      throw new Error("Unexpected workflow stream");
    },
    subscribe(event, scope) {
      ++listeners;
      let closed = false,
        pending: ((value: IteratorResult<unknown>) => void) | undefined;
      const queued: unknown[] = [];
      const values = subscribers.get(event) ?? new Set();
      subscribers.set(event, values);
      const emit = (value: unknown) => {
        if (pending) {
          const resolve = pending;
          pending = undefined;
          resolve({ done: false, value });
        } else queued.push(value);
      };
      values.add(emit);
      const close = () => {
        if (closed) return;
        closed = true;
        --listeners;
        values.delete(emit);
        scope?.signal?.removeEventListener("abort", close);
        pending?.({ done: true, value: undefined });
      };
      scope?.signal?.addEventListener("abort", close, { once: true });
      return {
        [Symbol.asyncIterator]() {
          return this;
        },
        next: () =>
          closed
            ? Promise.resolve({ done: true as const, value: undefined })
            : queued.length
              ? Promise.resolve({ done: false as const, value: queued.shift() })
              : new Promise((resolve) => {
                  pending = resolve;
                }),
        return: async () => {
          close();
          return { done: true as const, value: undefined };
        },
      };
    },
  };
  return {
    handle,
    emit(event: string, value: unknown) {
      for (const listener of subscribers.get(event) ?? []) listener(value);
    },
    get listeners() {
      return listeners;
    },
  };
}
function activationContext(
  signal: AbortSignal,
  query: ServiceHandle,
  runQuery?: ServiceHandle,
): PluginContext {
  return {
    signal,
    lifetime: new ResourceLifetime(signal),
    pluginId: "yomni.app-conversations",
    storagePath: "unused",
    grantedPermissions: new Set(),
    services: { workflowQuery: query, ...(runQuery ? { runQuery } : {}) },
  };
}

it("starts workspace composition with no business provider registered", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-workbench-lifecycle-"));
  const workspaceShellSource = await builtSource("workbench");
  const WORKSPACE_SHELL_OWNER = workspaceShellSource.manifest.id;
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (id) => join(root, id),
  );
  runtime.add(workspaceShellSource);
  try {
    await runtime.reconcile(new Set([WORKSPACE_SHELL_OWNER]));
    expect(
      runtime.available(WORKSPACE_SHELL_OWNER),
      JSON.stringify(runtime.list()),
    ).toBe(true);
    expect(runtime.slots.owner(WORKSPACE_MODE_SLOT)).toBe(
      WORKSPACE_SHELL_OWNER,
    );
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("releases conversation observers and discards queued RunQuery events from a stopped activation", async () => {
  const get = vi.fn(async () => ({ id: "session", projectId: "project" }));
  const query = workflowQuery(get),
    runs = workflowQuery();
  const source = await builtSource("conversation-views");
  const event = {
    type: "run.started" as const,
    sessionId: "session" as SessionId,
    runId: "run" as never,
  };
  runs.emit("event", event);
  expect(get).not.toHaveBeenCalled();
  expect(query.listeners).toBe(0);
  const first = new AbortController(),
    firstContext = activationContext(first.signal, query.handle, runs.handle);
  const previous = await (await source.load()).activate(firstContext);
  expect(query.listeners).toBe(1);
  expect(runs.listeners).toBe(1);
  runs.emit("event", event);
  const scope: ServiceCallContext = {
    caller: "example.reader",
    depth: 1,
    projectId: "project",
    signal: first.signal,
  };
  let cursor = 0;
  await vi.waitFor(async () => {
    const page = (await previous!.services![
      "yomni.app-conversations.events"
    ]!.methods.since!.call({ cursor: 0 }, scope)) as {
      cursor: number;
      events: unknown[];
    };
    expect(page.events).toHaveLength(1);
    cursor = page.cursor;
  });
  let finish!: (value: unknown) => void;
  get.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }) as never,
  );
  runs.emit("event", event);
  await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  first.abort();
  expect(query.listeners).toBe(0);
  expect(runs.listeners).toBe(0);
  runs.emit("event", event);
  expect(get).toHaveBeenCalledTimes(2);
  const second = new AbortController(),
    secondContext = activationContext(second.signal, query.handle, runs.handle);
  const contributions = await (await source.load()).activate(secondContext);
  expect(query.listeners).toBe(1);
  expect(runs.listeners).toBe(1);
  finish({ id: "session", projectId: "project" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const page = await contributions!.services![
    "yomni.app-conversations.events"
  ]!.methods.since!.call({ cursor }, { ...scope, signal: second.signal });
  expect(page).toMatchObject({ reset: true, events: [] });
  expect(() =>
    validateDeclarations(source.manifest, contributions),
  ).not.toThrow();
  second.abort();
  expect(query.listeners).toBe(0);
  expect(runs.listeners).toBe(0);
  await firstContext.lifetime.dispose();
  await secondContext.lifetime.dispose();
});

it("registers and removes tool presentation slots through the real tool owner's activation", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-tool-slots-"));
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (owner) => join(root, owner),
  );
  const source = await builtSource("agent-tools"),
    id = source.manifest.id;
  const slot = "yomni.agent-tools.ui.tool.result";
  runtime.add(source);
  try {
    expect(runtime.slots.owner(slot)).toBeUndefined();
    await runtime.reconcile(new Set([id]));
    expect(runtime.available(id), JSON.stringify(runtime.list())).toBe(true);
    expect(runtime.slots.owner(slot)).toBe(id);
    expect(
      runtime.slots.resolve(id, slot, { tool: {}, locale: "en" }, "").mode,
    ).toBe("ui");
    await runtime.reconcile(new Set());
    expect(runtime.slots.owner(slot)).toBeUndefined();
    expect(() => runtime.slots.resolve(id, slot, {}, "")).toThrow(
      "Slot unavailable",
    );
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("activates the agents provider against its published tool catalog", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-agents-catalog-"));
  const source = await builtSource("agents");
  const { manifest } = source;
  const { signal } = new AbortController();
  const lifetime = new ResourceLifetime(signal);
  try {
    const plugin = await (await source.load()).activate({
      pluginId: manifest.id,
      storagePath: root,
      signal,
      lifetime,
      withCallPolicy: (_, operation) => operation(),
      grantedPermissions: new Set(manifest.permissions),
      catalog: {
        list: () => [{
          manifest,
          generation: 1,
          enabled: true,
          available: false,
          demandable: true,
          state: "inactive",
          grantedPermissions: manifest.permissions,
        }],
        async *changes() {},
      },
    });
    expect(Object.values(plugin?.services ?? {}).some(
      (service) => service.contract === "yomni.tools.provider",
    )).toBe(true);
  } finally {
    await lifetime.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects access metadata that advertises a nonexistent service event", async () => {
  const source = await builtSource("conversation-views");
  const controller = new AbortController();
  try {
    const contributions = await (
      await source.load()
    ).activate(activationContext(controller.signal, workflowQuery().handle));
    const manifest = structuredClone(source.manifest);
    const access = manifest.declarations!.provides!.access!.find(
      (item) => item.target.kind === "service-event",
    )!;
    Object.assign(access.target, { operation: "missing" });
    expect(() => validateDeclarations(manifest, contributions)).toThrow(
      "Access target operation is not provided",
    );
  } finally {
    controller.abort();
  }
});
