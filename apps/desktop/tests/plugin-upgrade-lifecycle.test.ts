import { expect, it, vi } from "vitest";
import {
  PluginRuntime,
  parsePluginManifest,
  type PluginSource,
} from "@yomni/plugin-host";
import type { PluginContext, ServiceHandle } from "@yomni/contracts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginService } from "../src/main/plugins/plugin-service";
import { currentServiceHandle } from "../src/main/plugins/current-service-handle";

const providerId = "example.provider";
const serviceId = "example.provider.records";
const contract = { contract: "example.records", apiVersion: 1 } as const;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fixture() {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "unused",
  );
  const events: string[] = [];
  const contexts = new Map<string, PluginContext[]>();
  const waitEntered = deferred();
  const cleanupEntered = deferred();
  const cleanup = deferred();
  const unsubscribed = vi.fn();
  const source = (label: string, fail = false): PluginSource => ({
    manifest: parsePluginManifest({
      id: providerId,
      name: providerId,
      version: label,
      apiVersion: 1,
      main: "embedded",
      permissions: [],
      declarations: {},
      provides: { [serviceId]: contract },
    }),
    load: async () => ({
      activate: async (context) => {
        events.push(`${label}:activate`);
        context.lifetime.defer(async () => {
          events.push(`${label}:dispose`);
          if (label === "v1") {
            cleanupEntered.resolve();
            await cleanup.promise;
          }
          events.push(`${label}:disposed`);
        });
        if (fail) throw new Error("candidate startup failed");
        return {
          services: {
            [serviceId]: {
              ...contract,
              methods: {
                read: { call: async () => label },
                wait: {
                  call: async (_input, scope) => {
                    waitEntered.resolve();
                    await new Promise<void>((resolve) => {
                      if (scope.signal.aborted) resolve();
                      else
                        scope.signal.addEventListener(
                          "abort",
                          () => resolve(),
                          {
                            once: true,
                          },
                        );
                    });
                    events.push(`${label}:call-settled`);
                    return label;
                  },
                },
              },
              events: {
                changed: {
                  subscribe: (emit) => {
                    emit(label);
                    return unsubscribed;
                  },
                },
              },
            },
          },
        };
      },
      deactivate: async () => {
        events.push(`${label}:deactivate`);
      },
    }),
  });
  for (const mode of ["static", "dynamic", "unrelated"] as const) {
    const id = `example.${mode}`;
    runtime.add({
      manifest: parsePluginManifest({
        id,
        name: id,
        version: "1",
        apiVersion: 1,
        main: "embedded",
        permissions: [],
        declarations: {},
        ...(mode === "unrelated"
          ? {}
          : {
              consumes: {
                records: {
                  ...contract,
                  optional: true,
                  autoBind: true,
                  ...(mode === "dynamic" ? { bindingMode: "dynamic" } : {}),
                },
              },
            }),
      }),
      load: async () => ({
        activate: async (context) => {
          const history = contexts.get(mode) ?? [];
          history.push(context);
          contexts.set(mode, history);
          events.push(`${mode}:activate`);
          context.lifetime.finalize(() => {
            events.push(`${mode}:finalize`);
          });
          context.lifetime.defer(() => {
            events.push(`${mode}:dispose`);
          });
        },
        deactivate: async () => {
          events.push(`${mode}:deactivate`);
        },
      }),
    });
  }
  runtime.add(source("v1"));
  const wanted = new Set([
    providerId,
    "example.static",
    "example.dynamic",
    "example.unrelated",
  ]);
  const latest = (mode: string) => contexts.get(mode)!.at(-1)!;
  const handle = (mode: string): ServiceHandle | undefined =>
    latest(mode).services?.records;
  return {
    runtime,
    events,
    contexts,
    source,
    latest,
    handle,
    waitEntered,
    cleanupEntered,
    cleanup,
    unsubscribed,
    reconcile: () => runtime.reconcile(wanted),
  };
}

it("restarts a bound static consumer on same-ID replacement after draining the old instance", async () => {
  const f = fixture();
  try {
    await f.reconcile();
    const original = f.handle("static")!;
    const dynamic = f.latest("dynamic");
    const subscription = original.subscribe("changed");
    await expect(subscription.next()).resolves.toMatchObject({ value: "v1" });
    const pendingEvent = expect(subscription.next()).rejects.toThrow();
    const pendingCall = expect(original.call("wait", {})).rejects.toThrow();
    await f.waitEntered.promise;

    let removed = false;
    const removal = f.runtime.remove(providerId).then(() => {
      removed = true;
    });
    await f.cleanupEntered.promise;
    await Promise.all([pendingCall, pendingEvent]);
    expect(removed).toBe(false);
    expect(f.events).toContain("v1:call-settled");
    expect(f.unsubscribed).toHaveBeenCalledOnce();
    expect(f.latest("static").signal.aborted).toBe(true);
    expect(dynamic.signal.aborted).toBe(false);
    expect(() => f.runtime.add(f.source("v2"))).toThrow(
      "Plugin catalog cannot change during a lifecycle mutation",
    );

    f.cleanup.resolve();
    await removal;
    f.runtime.add(f.source("v2"));
    await f.reconcile();

    expect(f.contexts.get("static")).toHaveLength(2);
    expect(f.contexts.get("dynamic")).toHaveLength(1);
    expect(f.contexts.get("unrelated")).toHaveLength(1);
    expect(f.events.indexOf("static:deactivate")).toBeLessThan(
      f.events.indexOf("v1:dispose"),
    );
    expect(f.events.indexOf("v1:deactivate")).toBeLessThan(
      f.events.indexOf("v2:activate"),
    );
    await expect(f.handle("static")!.call("read", {})).resolves.toBe("v2");
    await expect(dynamic.services!.records!.call("read", {})).resolves.toBe(
      "v2",
    );
    await expect(original.call("read", {})).rejects.toThrow();
    expect(f.runtime.serviceConnections("example.static")[0]?.state).toBe(
      "connected",
    );
  } finally {
    f.cleanup.resolve();
    await f.runtime.close();
  }
});

it("reconnects static consumers when a failed same-ID candidate is replaced by the restored source", async () => {
  const f = fixture();
  f.cleanup.resolve();
  try {
    await f.reconcile();
    const original = f.handle("static")!;
    await f.runtime.remove(providerId);
    f.runtime.add(f.source("candidate", true));
    await f.reconcile();
    expect(
      f.runtime.list().find(({ manifest }) => manifest.id === providerId)
        ?.state,
    ).toBe("error");
    expect(f.handle("static")).toBeUndefined();

    await f.runtime.remove(providerId);
    f.runtime.add(f.source("restored"));
    await f.reconcile();

    await expect(f.handle("static")!.call("read", {})).resolves.toBe(
      "restored",
    );
    await expect(f.handle("dynamic")!.call("read", {})).resolves.toBe(
      "restored",
    );
    expect(f.contexts.get("dynamic")).toHaveLength(1);
    expect(f.contexts.get("unrelated")).toHaveLength(1);
    await expect(original.call("read", {})).rejects.toThrow();
  } finally {
    await f.runtime.close();
  }
});

it("admits native operations through the replacement connection after a plugin upgrade", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-native-rebind-"));
  const cleanupEntered = deferred();
  const cleanup = deferred();
  const reads = vi.fn();
  const source = (label: string): PluginSource => ({
    manifest: parsePluginManifest({
      id: providerId,
      name: providerId,
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: [],
      declarations: {},
      provides: { [serviceId]: contract },
    }),
    load: async () => ({
      activate: async (context) => {
        if (label === "old") {
          context.lifetime.defer(async () => {
            cleanupEntered.resolve();
            await cleanup.promise;
          });
        }
        return {
          services: {
            [serviceId]: {
              ...contract,
              methods: {
                read: {
                  call: async () => {
                    reads(label);
                    return label;
                  },
                },
              },
            },
          },
        };
      },
    }),
  });
  const consumer = "example.native-client";
  const service = new PluginService(
    join(root, "prefs.json"),
    join(root, "storage"),
    [],
    {
      development: true,
      embeddedSources: [
        source("old"),
        {
          manifest: parsePluginManifest({
            id: consumer,
            name: consumer,
            version: "1.0.0",
            apiVersion: 1,
            main: "embedded",
            permissions: [],
            declarations: {},
            consumes: { records: { ...contract, autoBind: true } },
          }),
          load: async () => ({ activate: async () => ({}) }),
        },
      ],
    },
  );
  try {
    await service.initialize();
    const native = currentServiceHandle(
      () => service.serviceHandle(consumer, "records"),
      (scope) =>
        service.admitNativeServiceHandle(consumer, "records", scope?.signal),
    );
    await expect(native.call("read", {})).resolves.toBe("old");
    const replacement = service.deployDevelopment("test", [source("new")]);
    await cleanupEntered.promise;
    expect(() => service.serviceHandle(consumer, "records")).toThrow(
      "Service consumer unavailable",
    );

    const pending = expect(native.call("read", {})).resolves.toBe("new");
    const controller = new AbortController();
    const cancelled = expect(
      native.call("read", {}, { signal: controller.signal }),
    ).rejects.toThrow("Cancelled native request");
    controller.abort(new Error("Cancelled native request"));
    await cancelled;
    expect(reads.mock.calls).toEqual([["old"]]);

    cleanup.resolve();
    await replacement;
    await pending;
    expect(reads.mock.calls).toEqual([["old"], ["new"]]);
  } finally {
    cleanup.resolve();
    await service.close();
    await rm(root, { recursive: true, force: true });
  }
});
