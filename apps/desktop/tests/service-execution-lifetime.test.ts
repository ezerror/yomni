import { afterEach, expect, it, vi } from "vitest";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import type {
  PluginContext,
  PluginService,
  ServiceCallerAuthority,
  ServiceHandle,
} from "@yomni/contracts";

afterEach(() => vi.useRealTimers());

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function fixture(
  service: PluginService,
  disposed: () => void = () => {},
) {
  const contract = {
    contract: service.contract,
    apiVersion: 1,
    transport: service.transport ?? "clone",
  } as const;
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "storage",
  );
  let handle!: ServiceHandle;
  const contexts: PluginContext[] = [];
  for (const provider of [true, false]) {
    const id = provider ? "example.provider" : "example.consumer";
    runtime.add({
      manifest: parsePluginManifest({
        id,
        name: id,
        apiVersion: 1,
        version: "1",
        main: "embedded",
        permissions: [],
        declarations: {},
        ...(provider
          ? { provides: { "example.provider.api": contract } }
          : { consumes: { api: { ...contract, autoBind: true } } }),
      }),
      load: async () => ({
        activate: async (context) => {
          if (!provider) {
            contexts.push(context);
            handle = context.services!.api!;
            return;
          }
          context.lifetime.defer(disposed);
          return { services: { "example.provider.api": service } };
        },
      }),
    });
  }
  const wanted = new Set(["example.provider", "example.consumer"]);
  await runtime.reconcile(wanted);
  return {
    runtime,
    contexts,
    wanted,
    handle,
    reconnect: () => runtime.reconcile(wanted),
  };
}

it("cancels the public call promptly and waits for real provider settlement before disposal", async () => {
  const entered = deferred(),
    finish = deferred();
  const order: string[] = [];
  const host = await fixture(
    {
      contract: "example.test",
      apiVersion: 1,
      methods: {
        work: {
          call: async (_input, context) => {
            entered.resolve();
            await new Promise<void>((resolve) =>
              context.signal.addEventListener("abort", () => resolve(), {
                once: true,
              }),
            );
            order.push("cancelled");
            await finish.promise;
            order.push("settled");
          },
        },
      },
    },
    () => {
      order.push("disposed");
    },
  );
  const call = host.handle.call("work", {});
  const rejected = expect(call).rejects.toThrow("PLUGIN_DEACTIVATED");
  await entered.promise;
  let stopped = false;
  const close = host.runtime.close().then(() => {
    stopped = true;
  });
  await rejected;
  expect(order).toEqual(["cancelled"]);
  expect(stopped).toBe(false);
  finish.resolve();
  await close;
  expect(order).toEqual(["cancelled", "settled", "disposed"]);
  expect(
    host.runtime.list().flatMap((entry) => (entry.error ? [entry.error] : [])),
  ).toEqual([]);
});

it("retains both a pending stream pull and asynchronous iterator return after cancellation", async () => {
  const entered = deferred(),
    finish = deferred(),
    cleaned = deferred();
  const disposed = vi.fn();
  const host = await fixture(
    {
      contract: "example.stream",
      apiVersion: 1,
      methods: {
        work: {
          call: async () => undefined,
          stream: () => ({
            [Symbol.asyncIterator]: () => ({
              next: async () => {
                entered.resolve();
                await finish.promise;
                return { done: false, value: "late" };
              },
              return: async () => {
                await cleaned.promise;
                return { done: true, value: undefined };
              },
            }),
          }),
        },
      },
    },
    disposed,
  );
  const stream = host.handle.stream("work", {});
  const rejected = expect(stream.next()).rejects.toThrow("PLUGIN_DEACTIVATED");
  await entered.promise;
  const close = host.runtime.close();
  await rejected;
  finish.resolve();
  await Promise.resolve();
  expect(disposed).not.toHaveBeenCalled();
  cleaned.resolve();
  await close;
  expect(disposed).toHaveBeenCalledOnce();
});

it("waits for cooperative settlement without a default drain deadline and isolates generations", async () => {
  vi.useFakeTimers();
  const entered = deferred(),
    finish = deferred();
  let generation = 0;
  const disposed = vi.fn();
  const host = await fixture(
    {
      contract: "example.test",
      apiVersion: 1,
      methods: {
        work: {
          call: async () => {
            if (++generation > 1) return "current";
            entered.resolve();
            await finish.promise;
            return "old";
          },
        },
      },
    },
    disposed,
  );
  const old = host.handle.call("work", {});
  const rejected = expect(old).rejects.toThrow("PLUGIN_DEACTIVATED");
  await entered.promise;
  const stop = host.runtime.reconcile(new Set());
  await rejected;
  let stopped = false;
  void stop.then(() => {
    stopped = true;
  });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(stopped).toBe(false);
  expect(disposed).not.toHaveBeenCalled();
  finish.resolve();
  await stop;
  expect(disposed).toHaveBeenCalledOnce();
  expect(
    host.runtime.list().some((entry) => entry.error?.includes("finalization")),
  ).toBe(false);
  await host.reconnect();
  const current = host.contexts.at(-1)!.services!.api!;
  expect(await current.call("work", {})).toBe("current");
  finish.resolve();
  await expect(host.handle.call("work", {})).rejects.toThrow();
  await host.runtime.close();
});

it("provides an immutable genuine caller snapshot whose authority expires across disable and re-enable", async () => {
  let caller: ServiceCallerAuthority | undefined;
  const host = await fixture({
    contract: "example.reference",
    apiVersion: 1,
    transport: "reference",
    methods: {
      read: {
        call: async (_input, context) => {
          caller = context.callerAuthority;
          return context.caller;
        },
      },
    },
  });
  expect(
    await host.handle.call("read", {
      caller: "forged",
      callerAuthority: { pluginId: "forged" },
    }),
  ).toBe("example.consumer");
  const old = caller!;
  expect(old.pluginId).toBe("example.consumer");
  expect(old.available()).toBe(true);
  expect(() => {
    (old.manifest as { name: string }).name = "changed";
  }).toThrow();
  expect(() => {
    (old.grantedPermissions as string[]).push("yomni.fs.write");
  }).toThrow();
  await host.runtime.reconcile(new Set(["example.provider"]));
  expect(old.signal.aborted).toBe(true);
  expect(old.available()).toBe(false);
  await host.reconnect();
  expect(old.available()).toBe(false);
  expect(await host.contexts.at(-1)!.services!.api!.call("read", {})).toBe(
    "example.consumer",
  );
  expect(caller!.available()).toBe(true);
  expect(caller).not.toBe(old);
  await host.runtime.close();
});

it("also retains a command's actual work after its cancelled UI request returns", async () => {
  const entered = deferred(),
    finish = deferred();
  const disposed = vi.fn();
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "storage",
  );
  const owner = "example.command";
  runtime.add({
    manifest: parsePluginManifest({
      id: owner,
      name: "Command",
      apiVersion: 1,
      version: "1",
      main: "embedded",
      permissions: [],
      declarations: {},
    }),
    load: async () => ({
      activate: async (context) => {
        context.lifetime.defer(disposed);
      },
    }),
  });
  await runtime.reconcile(new Set([owner]));
  runtime.commands.register(
    owner,
    [
      {
        id: owner + ".work",
        title: "Work",
        requiredPermissions: [],
        inputSchema: { type: "object" },
        run: async () => {
          entered.resolve();
          await finish.promise;
          return "late";
        },
      },
    ],
    runtime.lifetime(owner).signal,
  );
  const request = new AbortController();
  const call = runtime.commands.executeBound(
    owner,
    owner + ".work",
    {},
    { sessionId: "session", runId: "run", signal: request.signal },
    { id: "ui", locale: "en", sessionId: "session" },
    [owner + ".work"],
  );
  const rejected = expect(call).rejects.toThrow("request closed");
  await entered.promise;
  request.abort(new Error("request closed"));
  await rejected;
  const close = runtime.close();
  await Promise.resolve();
  expect(disposed).not.toHaveBeenCalled();
  finish.resolve();
  await close;
  expect(disposed).toHaveBeenCalledOnce();
});
