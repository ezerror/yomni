import { afterEach, expect, it, vi } from "vitest";
import type {
  PluginManifest,
  ServiceCallContext,
  ServiceHandle,
} from "@anypal/contracts";
import { FrontendServiceBroker, PluginRuntime } from "@anypal/plugin-host";
import { createFrontendServiceHandle } from "../../../packages/plugin-sdk/src/frontend-services";
import type { FrontendServiceTransport } from "@anypal/contracts/frontend-services";
import { hostIpcResult } from "../src/main/ipc/host-ipc-result";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
async function fixture() {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "unused",
  );
  cleanup.push(() => runtime.close());
  const subscribers = new Set<(value: unknown) => void>();
  const contexts: ServiceCallContext[] = [];
  const shared = { marker: "provider-result", nested: { value: "original" } };
  let callStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    callStarted = resolve;
  });
  let pulls = 0,
    returns = 0;
  let unblock: (() => void) | undefined;
  const provider: PluginManifest = {
    id: "example.transport-provider",
    name: "Provider",
    apiVersion: 1,
    version: "1.0.0",
    main: "provider.js",
    permissions: [],
    declarations: {},
    provides: {
      "example.transport-provider.data": {
        contract: "example.transport.data",
        apiVersion: 1,
      },
      "example.transport-provider.reference": {
        contract: "example.transport.reference",
        apiVersion: 1,
        transport: "reference",
      },
    },
  };
  runtime.add({
    manifest: provider,
    load: async () => ({
      activate: async () => ({
        services: {
          "example.transport-provider.data": {
            contract: "example.transport.data",
            apiVersion: 1,
            methods: {
              shared: {
                call: async () => shared,
                stream: async function* () {
                  yield shared;
                },
              },
              echo: {
                call: async (input, context) => {
                  contexts.push(context);
                  return input;
                },
              },
              snapshot: {
                call: async () => {
                  for (const emit of subscribers) emit({ revision: 1 });
                  return { revision: 1 };
                },
              },
              fail: {
                call: async () => {
                  throw new Error("provider failed");
                },
              },
              hold: {
                call: async (_input, context) => {
                  callStarted();
                  await new Promise<void>((resolve) => {
                    if (context.signal.aborted) resolve();
                    else
                      context.signal.addEventListener(
                        "abort",
                        () => resolve(),
                        {
                          once: true,
                        },
                      );
                  });
                  return "late";
                },
              },
              sequence: {
                call: async () => undefined,
                stream: (_input, context): AsyncIterableIterator<unknown> => {
                  contexts.push(context);
                  return {
                    [Symbol.asyncIterator]() {
                      return this;
                    },
                    next: async () => ({ done: false, value: ++pulls }),
                    return: async () => {
                      ++returns;
                      return { done: true, value: undefined };
                    },
                  };
                },
              },
              waiting: {
                call: async () => undefined,
                stream: (): AsyncIterableIterator<unknown> => ({
                  [Symbol.asyncIterator]() {
                    return this;
                  },
                  next: async () => {
                    await new Promise<void>((resolve) => {
                      unblock = resolve;
                    });
                    return { done: false, value: "late" };
                  },
                  return: async () => {
                    ++returns;
                    return { done: true, value: undefined };
                  },
                }),
              },
              nonclone: {
                call: async () => undefined,
                stream: async function* () {
                  yield () => {};
                },
              },
            },
            events: {
              changed: {
                subscribe: (emit) => {
                  subscribers.add(emit);
                  return () => subscribers.delete(emit);
                },
              },
            },
          },
          "example.transport-provider.reference": {
            contract: "example.transport.reference",
            apiVersion: 1,
            transport: "reference",
            methods: {
              capability: { call: async () => ({ secret: Symbol() }) },
            },
          },
        },
      }),
    }),
  });
  const consumer: PluginManifest = {
    id: "example.transport-page",
    name: "Page",
    apiVersion: 1,
    version: "1.0.0",
    main: "page.js",
    permissions: [],
    declarations: {},
    consumes: {
      data: {
        contract: "example.transport.data",
        apiVersion: 1,
        autoBind: true,
        optional: true,
        bindingMode: "dynamic",
      },
      reference: {
        contract: "example.transport.reference",
        apiVersion: 1,
        transport: "reference",
        autoBind: true,
      },
    },
  };
  let pageContext!: import("@anypal/contracts").PluginContext;
  runtime.add({
    manifest: consumer,
    load: async () => ({
      async activate(context) {
        pageContext = context;
      },
    }),
  });
  const wanted = new Set([provider.id, consumer.id]);
  await runtime.reconcile(wanted);
  expect(
    runtime.available(consumer.id),
    JSON.stringify(
      runtime.list().map((entry) => ({
        id: entry.manifest.id,
        state: entry.state,
        error: entry.error,
      })),
    ),
  ).toBe(true);
  const broker = new FrontendServiceBroker();
  const controller = new AbortController();
  const key = {};
  const source = {
    key,
    signal: controller.signal,
    scope: { projectId: "bound-project", sessionId: "bound-session" },
    handle: (
      alias: string,
      binding?: import("@anypal/contracts").ServiceBinding,
      scope?: import("@anypal/contracts").ServiceCallScope,
    ) => {
      const required = consumer.consumes?.[alias];
      if (!required || required.transport === "reference")
        throw new Error("Frontend data service required");
      return binding
        ? runtime.selectService(consumer.id, alias, binding, scope)
        : runtime.serviceHandle(consumer.id, alias, "bound-project");
    },
  };
  const transport: FrontendServiceTransport = {
    call: async <T>(
      alias: string,
      method: string,
      input: unknown,
      options?: { timeoutMs?: number },
    ) => (await broker.call(source, { alias, method, input, ...options })) as T,
    open: async (request) => broker.open(source, request),
    next: (id) => broker.next(source, id),
    close: async (id) => broker.close(source, id),
  };
  return {
    runtime,
    pageContext,
    provider,
    consumer,
    wanted,
    broker,
    source,
    transport,
    controller,
    subscribers,
    contexts,
    shared,
    started,
    pulls: () => pulls,
    returns: () => returns,
    unblock: () => unblock?.(),
  };
}

it("opens subscriptions before snapshots and clones complete data beyond the former frontend limits", async () => {
  const host = await fixture();
  const handle = createFrontendServiceHandle(host.transport, "data");
  const events = handle.subscribe("changed");
  expect(await handle.call("snapshot", {})).toEqual({ revision: 1 });
  expect(await events.next()).toEqual({ done: false, value: { revision: 1 } });
  const data = { body: "conversation body ".repeat(30_000) };
  const result = await handle.call("echo", data);
  expect(result).toEqual(data);
  expect(result).not.toBe(data);
  expect(host.contexts.at(-1)).toMatchObject({
    caller: host.consumer.id,
    projectId: "bound-project",
    sessionId: "bound-session",
  });
  await events.return?.();
  expect(host.subscribers.size).toBe(0);
});

it("does not prefetch streams or advance a retry checkpoint until the next pull", async () => {
  const host = await fixture();
  const opened = await host.broker.open(host.source, {
    kind: "stream",
    alias: "data",
    method: "sequence",
  });
  expect(host.pulls()).toBe(0);
  expect(host.contexts).toHaveLength(0);
  expect(await host.broker.next(host.source, opened.id)).toEqual({
    done: false,
    value: 1,
  });
  await Promise.resolve();
  expect(host.pulls()).toBe(1);
  await host.transport.close(opened.id);
  expect(host.returns()).toBe(1);
  expect(host.pulls()).toBe(1);
  await expect(host.transport.next(opened.id)).rejects.toThrow("unavailable");
});

it("rejects concurrent next and foreign-page channels without closing the accepted pull", async () => {
  const host = await fixture();
  const opened = await host.transport.open({
    kind: "stream",
    alias: "data",
    method: "waiting",
  });
  const first = host.transport.next(opened.id);
  await expect(host.transport.next(opened.id)).rejects.toMatchObject({
    code: "CONCURRENT_PULL",
  });
  await expect(
    host.broker.next({ ...host.source, key: {} }, opened.id),
  ).rejects.toThrow("unavailable");
  expect(() =>
    host.broker.close({ ...host.source, key: {} }, opened.id),
  ).toThrow("unavailable");
  host.unblock();
  expect(await first).toEqual({ done: false, value: "late" });
  await host.transport.close(opened.id);
  expect(host.returns()).toBe(1);
});

it("return and source revocation cancel pending uncooperative pulls without delivering late values", async () => {
  const host = await fixture();
  const handle = createFrontendServiceHandle(host.transport, "data");
  const stream = handle.stream("waiting", {});
  const first = stream.next();
  const rejected = expect(first).rejects.toThrow();
  await vi.waitFor(() => expect(host.returns()).toBe(0));
  // Ensure its asynchronous open has reached the first pull.
  await new Promise((resolve) => setTimeout(resolve, 0));
  host.broker.revoke(host.source.key);
  await rejected;
  expect(host.returns()).toBe(1);
  host.unblock();
  await stream.return?.();
  const next = handle.subscribe("changed");
  await vi.waitFor(() => expect(host.subscribers.size).toBe(1));
  host.controller.abort(new Error("page closed"));
  expect(host.subscribers.size).toBe(0);
  await expect(next.next()).rejects.toThrow();
});

it("pins provider generations and closes channels after serialization failures", async () => {
  const host = await fixture();
  const stream = await host.transport.open({
    kind: "stream",
    alias: "data",
    method: "sequence",
  });
  expect(await host.transport.next(stream.id)).toMatchObject({ value: 1 });
  await host.runtime.reconcile(new Set());
  await expect(host.transport.next(stream.id)).rejects.toThrow();
  await host.runtime.reconcile(host.wanted);
  await expect(host.transport.next(stream.id)).rejects.toThrow("unavailable");
  const invalid = await host.transport.open({
    kind: "stream",
    alias: "data",
    method: "nonclone",
  });
  await expect(host.transport.next(invalid.id)).rejects.toMatchObject({
    code: "SERIALIZATION",
  });
  await expect(host.transport.next(invalid.id)).rejects.toThrow("unavailable");
  await expect(
    host.transport.call("reference", "capability", {}),
  ).rejects.toThrow("data service");
  await expect(host.transport.call("undeclared", "echo", {})).rejects.toThrow(
    "data service",
  );
});

it("SDK aborts a call and cleans up subscription registration completed after return", async () => {
  const host = await fixture();
  const handle = createFrontendServiceHandle(host.transport, "data");
  const controller = new AbortController();
  const stream = handle.stream("waiting", {}, { signal: controller.signal });
  const next = stream.next();
  const rejected = expect(next).rejects.toThrow("cancelled locally");
  await new Promise((resolve) => setTimeout(resolve, 0));
  controller.abort(new Error("cancelled locally"));
  await rejected;
  expect(host.returns()).toBe(1);
  host.unblock();
  const events = handle.subscribe("changed");
  await events.return?.();
  await vi.waitFor(() => expect(host.subscribers.size).toBe(0));
  expect(
    await handle.call(
      "echo",
      { value: "project data" },
      { projectId: "other-project", sessionId: "other-session" },
    ),
  ).toEqual({ value: "project data" });
  expect(host.contexts.at(-1)).toMatchObject({
    caller: host.consumer.id,
    projectId: "other-project",
    sessionId: "other-session",
  });
});

it("keeps concurrent conversation scopes independent through an explicitly selected provider", async () => {
  const host = await fixture();
  const handle = createFrontendServiceHandle(host.transport, "data", 1, {
    provider: host.provider.id,
    service: "example.transport-provider.data",
  });
  const results = await Promise.all([
    handle.call("echo", { conversation: "first" }, { sessionId: "first" }),
    handle.call("echo", { conversation: "second" }, { sessionId: "second" }),
  ]);
  expect(results).toEqual([
    { conversation: "first" },
    { conversation: "second" },
  ]);
  expect(
    host.contexts.map(({ caller, sessionId }) => ({ caller, sessionId })),
  ).toEqual([
    { caller: host.consumer.id, sessionId: "first" },
    { caller: host.consumer.id, sessionId: "second" },
  ]);
});

it("selecting an already active provider leaves declaration subscriptions unchanged", async () => {
  const host = await fixture();
  const controller = new AbortController();
  const changes = host.pageContext.catalog!.changes(controller.signal);
  let invalidations = 0;
  const pending = changes.next().then(
    () => {
      invalidations++;
    },
    () => {},
  );
  const handle = createFrontendServiceHandle(host.transport, "data", 1, {
    provider: host.provider.id,
    service: "example.transport-provider.data",
  });
  await handle.call("echo", { value: 1 });
  await handle.call("echo", { value: 2 });
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(invalidations).toBe(0);
  controller.abort();
  await pending;
  await changes.return?.();
});

it.each([
  { operation: "call", cancellation: "page" },
  { operation: "call", cancellation: "revoke" },
  { operation: "subscription", cancellation: "page" },
  { operation: "subscription", cancellation: "revoke" },
] as const)(
  "cancels $operation admission on $cancellation while a shared provider is still loading",
  async ({ operation, cancellation }) => {
    const broker = new FrontendServiceBroker();
    const page = new AbortController();
    let release!: (handle: ServiceHandle) => void;
    const loading = new Promise<ServiceHandle>((resolve) => {
      release = resolve;
    });
    const call = vi.fn(async () => "ready");
    const subscribe = vi.fn(async function* () {
      yield "changed";
    });
    const handle: ServiceHandle = {
      apiVersion: 1,
      call,
      stream: async function* () {
        yield "ready";
      },
      subscribe,
    };
    const source = {
      key: {},
      signal: page.signal,
      scope: {},
      handle: vi.fn(() => loading),
    };
    const other = {
      ...source,
      key: {},
      signal: new AbortController().signal,
    };
    const pending =
      operation === "call"
        ? broker.call(source, { alias: "data", method: "read" })
        : broker.open(source, {
            alias: "data",
            method: "changed",
            kind: "subscription",
          });
    let settled = false;
    void pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    const rejected = expect(pending).rejects.toThrow(
      cancellation === "page" ? "page closed" : "source revoked",
    );
    const surviving = broker.call(other, { alias: "data", method: "read" });
    try {
      if (cancellation === "page") page.abort(new Error("page closed"));
      else broker.revoke(source.key);
      await vi.waitFor(() => expect(settled).toBe(true));
      await rejected;
      expect(call).not.toHaveBeenCalled();
      expect(subscribe).not.toHaveBeenCalled();
    } finally {
      release(handle);
      await rejected.catch(() => {});
      await expect(surviving).resolves.toBe("ready");
    }
    expect(call).toHaveBeenCalledOnce();
    expect(subscribe).not.toHaveBeenCalled();
  },
);

it.each([
  { operation: "call", lifecycle: "stop" },
  { operation: "call", lifecycle: "remove" },
  { operation: "subscription", lifecycle: "stop" },
  { operation: "subscription", lifecycle: "remove" },
] as const)(
  "transports pending $operation cancellation as data when its provider is $lifecycle",
  async ({ operation, lifecycle }) => {
    const host = await fixture();
    let response: ReturnType<typeof hostIpcResult>;
    if (operation === "call") {
      response = hostIpcResult(() =>
        host.broker.call(host.source, { alias: "data", method: "hold" }),
      );
      await host.started;
    } else {
      const channel = await host.broker.open(host.source, {
        alias: "data",
        method: "changed",
        kind: "subscription",
      });
      response = hostIpcResult(() => host.broker.next(host.source, channel.id));
    }
    const cancelled = expect(response).resolves.toMatchObject({
      ok: false,
      error: {
        code: "CANCELLED",
        source: "plugin-service",
        retryable: false,
      },
    });
    host.wanted.delete(host.provider.id);
    const stopping =
      lifecycle === "stop"
        ? host.runtime.reconcile(host.wanted)
        : host.runtime.remove(host.provider.id);
    await cancelled;
    await stopping;
    expect(host.subscribers.size).toBe(0);
  },
);

it("keeps an ordinary provider failure rejected at the IPC boundary", async () => {
  const host = await fixture();
  await expect(
    hostIpcResult(() =>
      host.broker.call(host.source, { alias: "data", method: "fail" }),
    ),
  ).rejects.toThrow("provider failed");
});

it("isolates clone call, stream and subscription results once at the provider boundary", async () => {
  const host = await fixture();
  const originalClone = globalThis.structuredClone;
  let copies = 0;
  const clone = vi
    .spyOn(globalThis, "structuredClone")
    .mockImplementation((value, options) => {
      if (
        value &&
        typeof value === "object" &&
        (value as { marker?: unknown }).marker === "provider-result"
      )
        copies++;
      return originalClone(value, options);
    });
  try {
    const call = (await host.broker.call(host.source, {
      alias: "data",
      method: "shared",
    })) as typeof host.shared;
    expect(copies).toBe(1);
    host.shared.nested.value = "after call";
    expect(call.nested.value).toBe("original");
    copies = 0;
    const stream = await host.broker.open(host.source, {
      alias: "data",
      method: "shared",
      kind: "stream",
    });
    const chunk = await host.broker.next(host.source, stream.id);
    expect(copies).toBe(1);
    host.shared.nested.value = "after stream";
    expect(chunk).toMatchObject({
      done: false,
      value: { nested: { value: "after call" } },
    });
    host.broker.close(host.source, stream.id);
    copies = 0;
    const subscription = await host.broker.open(host.source, {
      alias: "data",
      method: "changed",
      kind: "subscription",
    });
    for (const emit of host.subscribers) emit(host.shared);
    host.shared.nested.value = "after event";
    expect(await host.broker.next(host.source, subscription.id)).toMatchObject({
      done: false,
      value: { nested: { value: "after stream" } },
    });
    expect(copies).toBe(1);
    host.broker.close(host.source, subscription.id);
    await expect(
      host.broker.open(host.source, {
        alias: "reference",
        method: "capability",
        kind: "call",
      }),
    ).rejects.toThrow("Frontend data service required");
  } finally {
    clone.mockRestore();
  }
});
