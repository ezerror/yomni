import { expect, it } from "vitest";
import { parsePluginManifest, PluginRuntime } from "@yomni/plugin-host";
import type { PluginContext, ServiceHandle } from "@yomni/contracts/plugin";
import { yomni } from "../../../packages/plugin-sdk/src/yomni";
import { bindPluginModule } from "../../../packages/plugin-sdk/src/yomni-binding";
import { definePlugin } from "../../../packages/plugin-sdk/src/registration";

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it("commits through declared services from SDK finalizers without reopening ordinary capabilities", async () => {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "fixture-storage",
  );
  const entered = gate();
  const release = gate();
  const lateRelease = gate();
  const writes: unknown[] = [];
  const failures: unknown[] = [];
  const checked =
    (
      callback: (
        lease: import("@yomni/contracts").PluginFinalizationLease,
      ) => Promise<void>,
    ) =>
    async (lease: import("@yomni/contracts").PluginFinalizationLease) => {
      try {
        await callback(lease);
      } catch (error) {
        failures.push(error);
        throw error;
      }
    };
  let ordinaryServices: PluginContext["services"];
  let ordinaryCommand!: typeof yomni.command;
  let existing!: ServiceHandle;
  let late!: Promise<unknown>;
  let expiredServiceEvents!: () => boolean;
  let lateProvider!: Promise<unknown>;
  let signal!: AbortSignal;

  runtime.add({
    manifest: parsePluginManifest({
      apiVersion: 1,
      id: "example.storage",
      name: "Storage",
      version: "1.0.0",
      main: "embedded",
      permissions: [],
      declarations: {},
      provides: {
        "example.storage.records": {
          contract: "example.records",
          apiVersion: 1,
        },
      },
    }),
    load: async () =>
      bindPluginModule(
        definePlugin(() => ({
          services: {
            "example.storage.records": {
              contract: "example.records",
              apiVersion: 1,
              methods: {
                save: {
                  call: async (value, context) => {
                    expect(context.finalization).toBeDefined();
                    expect(yomni.lifetime.phase).toBe("draining");
                    expect(() => yomni.command).toThrow(
                      "Only completion services",
                    );
                    if ((value as { writer: string }).writer === "parent") {
                      const subscribers = yomni.serviceEvents!.hasSubscribers;
                      lateProvider = (async () => {
                        await lateRelease.promise;
                        return subscribers("unused", "terminal", {
                          sessionId: "",
                          runId: "",
                          signal: context.signal,
                        });
                      })();
                      void lateProvider.catch(() => {});
                    }
                    return yomni.withCallPolicy!(
                      { permissionBudget: [], readOnly: false },
                      () => {
                        if ((value as { writer: string }).writer === "parent") {
                          expect(
                            runtime.currentCallPolicy()?.permissionBudget,
                          ).toEqual([]);
                          expect(runtime.currentCallPolicy()?.readOnly).toBe(
                            true,
                          );
                        }
                        writes.push(value);
                        return value;
                      },
                    );
                  },
                  stream: async function* (value, context) {
                    expect(context.finalization).toBeDefined();
                    expect(yomni.lifetime.phase).toBe("draining");
                    yield value;
                    await Promise.resolve();
                    expect(yomni.serviceEvents).toBeDefined();
                    expect(() => yomni.tasks).toThrow(
                      "Only completion services",
                    );
                    yield { finished: true };
                  },
                },
              },
            },
          },
        })),
      ),
  });
  runtime.add({
    manifest: parsePluginManifest({
      apiVersion: 1,
      id: "example.writer",
      name: "Writer",
      version: "1.0.0",
      main: "embedded",
      permissions: [],
      declarations: {},
      consumes: {
        records: { contract: "example.records", apiVersion: 1, autoBind: true },
      },
    }),
    load: async () =>
      bindPluginModule(
        definePlugin(() => {
          signal = yomni.signal;
          ordinaryServices = yomni.services;
          ordinaryCommand = yomni.command;
          existing = yomni.services!.records!;
          const lifetime = yomni.lifetime;
          expect(lifetime).toBe(yomni.lifetime);
          expect(lifetime.signal).toBe(signal);
          const child = lifetime.fork();
          child.finalize(async (lease) => {
            lease.assertActive();
            await yomni.services!.records!.call("save", { writer: "child" });
          });
          lifetime.finalize(
            checked(async (lease) => {
              entered.resolve();
              await release.promise;
              lease.assertActive();
              expect(signal.aborted).toBe(true);
              expect(yomni.lifetime.phase).toBe("draining");
              expect(yomni.services!.records).toBeDefined();
              expect(() => yomni.command).toThrow("Only completion services");
              expect(() => yomni.tasks).toThrow("Only completion services");
              expect(() => yomni.picker).toThrow("Only completion services");
              expect(() => yomni.lifetime.fork()).toThrow("Lifetime mutation");
              await yomni.withCallPolicy!(
                { permissionBudget: [], readOnly: true },
                () => existing.call("save", { writer: "parent" }),
              );
              const streamed: unknown[] = [];
              for await (const value of yomni.services!.records!.stream(
                "save",
                {
                  streamed: true,
                },
              ))
                streamed.push(value);
              expect(streamed).toEqual([
                { streamed: true },
                { finished: true },
              ]);
              const subscribers = yomni.serviceEvents!.hasSubscribers;
              expiredServiceEvents = () =>
                subscribers("unused", "terminal", {
                  sessionId: "",
                  runId: "",
                  signal: lease.signal,
                });
              late = (async () => {
                await lateRelease.promise;
                return yomni.services!.records!.call("save", {
                  writer: "late",
                });
              })();
              void late.catch(() => {});
            }),
          );
        }),
      ),
  });

  try {
    await runtime.reconcile(new Set(["example.storage", "example.writer"]));
    expect(runtime.list().every((entry) => entry.state === "active")).toBe(
      true,
    );
    const closing = runtime.close();
    await entered.promise;
    expect(() => ordinaryServices!.records).toThrow();
    expect(() => ordinaryCommand.execute("example.any", {})).toThrow();
    release.resolve();
    await closing;
    expect(failures).toEqual([]);
    expect(writes).toEqual([{ writer: "child" }, { writer: "parent" }]);
    expect(() => expiredServiceEvents()).toThrow();
    lateRelease.resolve();
    await expect(late).rejects.toThrow();
    await expect(lateProvider).rejects.toThrow();
    expect(writes).toHaveLength(2);
  } finally {
    release.resolve();
    lateRelease.resolve();
    await runtime.close();
  }
});
