import { describe, expect, it, vi } from "vitest";
import type {
  PluginContext,
  PluginManifest,
  PluginModule,
  ServiceCallContext,
  ServiceHandle,
} from "@yomni/contracts";
import {
  HOST_CAPABILITIES,
  hostCompatibilityIssues,
  requiredHostCapabilities,
} from "@yomni/contracts";
import { parsePluginManifest, PluginRuntime } from "@yomni/plugin-host";
import { manifestFingerprint } from "../src/main/plugins/grant-ledger";

const permission = "example.data.read";
const definition = {
  id: permission,
  title: "Read data",
  description: "Read provider data",
  scope: "global" as const,
};
const contract = {
  contract: "example.inspect",
  apiVersion: 1,
  transport: "reference" as const,
};
const manifest = (id: string, extra: Partial<PluginManifest> = {}) =>
  parsePluginManifest({
    id,
    name: id,
    apiVersion: 1,
    version: "1",
    main: "embedded",
    declarations: {},
    permissions: [],
    ...extra,
  });
const runtime = () =>
  new PluginRuntime(
    [],
    () => true,
    async () => "unused",
  );
const source = (
  id: string,
  activate: PluginModule["activate"],
  extra: Partial<PluginManifest> = {},
) => ({
  manifest: manifest(id, extra),
  load: async () => ({ activate }),
});
const permissionProvider = () =>
  source("example.data", async () => ({ permissions: [definition] }), {
    permissions: [permission],
    declarations: { provides: { permissions: [definition] } },
  });
const consumer = (
  activate: PluginModule["activate"],
  extra: Partial<PluginManifest> = {},
) =>
  source("example.consumer", activate, {
    permissions: [permission],
    optionalPermissions: [permission],
    ...extra,
  });

describe("optional permission providers", () => {
  it("pins read and write authorization separately within the same contract and keeps read work alive when write authority is withdrawn", async () => {
    const host = runtime();
    const read = "yomni.storage.read";
    let client!: PluginContext;
    let finishRead!: (value: string) => void;
    let readCall!: ServiceCallContext;
    let writeCall!: ServiceCallContext;
    let emitRead!: (value: unknown) => void;
    const eventContexts: ServiceCallContext[] = [];
    const changed = vi.fn();
    host.add(permissionProvider());
    host.add(
      source(
        "example.inspect",
        async () => ({
          services: {
            "example.inspect.api": {
              ...contract,
              methods: {
                read: {
                  requiredPermissions: [read],
                  call: async (_input, context) => {
                    readCall = context;
                    return new Promise<string>((resolve) => {
                      finishRead = resolve;
                    });
                  },
                },
                write: {
                  requiredPermissions: [permission],
                  call: async (_input, context) => {
                    writeCall = context;
                    await new Promise<void>((resolve) =>
                      context.signal.addEventListener(
                        "abort",
                        () => resolve(),
                        { once: true },
                      ),
                    );
                    context.signal.throwIfAborted();
                  },
                },
                capture: {
                  requiredPermissions: [permission],
                  call: async () => "written",
                },
              },
              events: {
                changed: {
                  requiredPermissions: [read],
                  subscribe: (emit, context) => {
                    emitRead = emit;
                    eventContexts.push(context);
                    return () => {};
                  },
                },
                edited: {
                  requiredPermissions: [permission],
                  subscribe: (_emit, context) => {
                    eventContexts.push(context);
                    return changed;
                  },
                },
              },
            },
          },
        }),
        {
          permissions: [read, permission],
          optionalPermissions: [permission],
          provides: { "example.inspect.api": contract },
        },
      ),
    );
    host.add(
      consumer(
        async (context) => {
          client = context;
        },
        {
          permissions: [read, permission],
          optionalPermissions: [permission],
          consumes: { inspect: { ...contract, autoBind: true } },
        },
      ),
    );
    const all = new Set([
      "example.data",
      "example.inspect",
      "example.consumer",
    ]);
    let reading: AsyncIterableIterator<unknown> | undefined;
    let editing: AsyncIterableIterator<unknown> | undefined;
    try {
      await host.reconcile(all);
      const old = client.services!.inspect!;
      reading = old.subscribe("changed");
      editing = old.subscribe("edited");
      const nextRead = reading.next();
      const nextEdit = editing.next();
      const editRevoked = expect(nextEdit).rejects.toThrow();
      const pendingRead = old.call("read", {});
      const pendingWrite = old.call("write", {});
      const writeRevoked = expect(pendingWrite).rejects.toThrow();
      await vi.waitFor(() => expect(writeCall).toBeDefined());
      await host.reconcile(new Set(["example.inspect", "example.consumer"]));
      await Promise.all([editRevoked, writeRevoked]);
      expect(readCall.signal.aborted).toBe(false);
      expect(readCall.authorizationSignal!.aborted).toBe(false);
      expect(eventContexts.map((context) => context.signal.aborted)).toEqual([
        false,
        true,
      ]);
      expect(changed).toHaveBeenCalledOnce();
      finishRead("complete");
      expect(await pendingRead).toBe("complete");
      emitRead("still subscribed");
      expect(await nextRead).toEqual({
        done: false,
        value: "still subscribed",
      });
      expect(client.services!.inspect).toBeDefined();
      await expect(old.call("capture", {})).rejects.toThrow();
      await host.reconcile(all);
      // The old write operation stays revoked; only a newly acquired handle
      // may use the permission provider's new activation.
      await expect(old.call("capture", {})).rejects.toThrow();
      expect(await client.services!.inspect!.call("capture", {})).toBe(
        "written",
      );
      const stillReading = reading.next();
      emitRead("new write generation, same read subscription");
      expect(await stillReading).toEqual({
        done: false,
        value: "new write generation, same read subscription",
      });
    } finally {
      finishRead?.("complete");
      await reading?.return?.();
      await editing?.return?.();
      await host.close();
    }
  });
  it("completes management of an optional provider while unrelated subscriptions survive and protected calls are revoked", async () => {
    const host = runtime();
    const manage = "example.management.write";
    const managementContract = { ...contract, contract: "example.management" };
    const protectedContract = { ...contract, contract: "example.protected" };
    const manageDefinition = {
      id: manage,
      title: "Manage",
      description: "Manage providers",
      scope: "global" as const,
    };
    const selected = new Set([
      "example.data",
      "example.management",
      "example.protected",
      "example.consumer",
    ]);
    const without = new Set(
      [...selected].filter((id) => id !== "example.data"),
    );
    let context!: PluginContext;
    let emit!: (value: unknown) => void;
    let activeCall!: ServiceCallContext;
    host.add(permissionProvider());
    host.add(
      source(
        "example.management",
        async () => ({
          permissions: [manageDefinition],
          services: {
            "example.management.api": {
              ...managementContract,
              methods: {
                capture: {
                  requiredPermissions: [manage],
                  call: async (_input, call) => call,
                },
                disable: {
                  requiredPermissions: [manage],
                  call: async (_input, call) => {
                    await host.reconcile(without);
                    call.signal.throwIfAborted();
                    return { enabled: false };
                  },
                },
              },
              events: {
                changed: {
                  requiredPermissions: [manage],
                  subscribe: (listener) => {
                    emit = listener;
                    return () => {};
                  },
                },
              },
            },
          },
        }),
        {
          permissions: [manage, permission],
          optionalPermissions: [permission],
          declarations: { provides: { permissions: [manageDefinition] } },
          provides: { "example.management.api": managementContract },
        },
      ),
    );
    host.add(
      source(
        "example.protected",
        async () => ({
          services: {
            "example.protected.api": {
              ...protectedContract,
              methods: {
                wait: {
                  requiredPermissions: [permission],
                  call: async (_input, call) => {
                    activeCall = call;
                    await new Promise<void>((resolve) =>
                      call.signal.addEventListener("abort", () => resolve(), {
                        once: true,
                      }),
                    );
                    call.signal.throwIfAborted();
                  },
                },
              },
            },
          },
        }),
        {
          permissions: [permission],
          optionalPermissions: [permission],
          provides: { "example.protected.api": protectedContract },
        },
      ),
    );
    host.add(
      consumer(
        async (value) => {
          context = value;
        },
        {
          permissions: [manage, permission],
          optionalPermissions: [permission],
          consumes: {
            management: { ...managementContract, autoBind: true },
            protected: {
              ...protectedContract,
              autoBind: true,
              optional: true,
              bindingMode: "dynamic",
            },
          },
        },
      ),
    );
    let subscription: AsyncIterableIterator<unknown> | undefined;
    try {
      await host.reconcile(selected);
      const generation = context
        .catalog!.list()
        .find((row) => row.manifest.id === "example.consumer")?.generation;
      const management = context.services!.management!;
      const captured = (await management.call(
        "capture",
        {},
      )) as ServiceCallContext;
      subscription = management.subscribe("changed");
      const next = subscription.next();
      const protectedHandle = context.services!.protected!;
      const affected = protectedHandle.call("wait", {});
      const revoked = expect(affected).rejects.toThrow();
      await vi.waitFor(() => expect(activeCall).toBeDefined());
      expect(await management.call("disable", {})).toEqual({ enabled: false });
      await revoked;
      expect(activeCall.signal.aborted).toBe(true);
      expect(context.signal.aborted).toBe(false);
      expect(captured.authorizationSignal!.aborted).toBe(false);
      expect(captured.callerAuthority!.available()).toBe(true);
      expect(captured.callerAuthority!.grantedPermissions).not.toContain(
        permission,
      );
      emit({ value: "still subscribed" });
      expect(await next).toEqual({
        done: false,
        value: { value: "still subscribed" },
      });
      expect(
        context
          .catalog!.list()
          .find((row) => row.manifest.id === "example.consumer")?.generation,
      ).toBe(generation);
      await host.reconcile(selected);
      expect(context.grantedPermissions.has(permission)).toBe(true);
      expect(captured.callerAuthority!.grantedPermissions).not.toContain(
        permission,
      );
      await expect(protectedHandle.call("wait", {})).rejects.toThrow();
      expect(
        (
          (await management.call("capture", {})) as ServiceCallContext
        ).callerAuthority!.available(),
      ).toBe(true);
    } finally {
      await subscription?.return?.();
      await host.close();
    }
  });
  it("validates a unique subset, fingerprints it and requires explicit host support", () => {
    const required = manifest("example.consumer", {
      permissions: [permission],
    });
    const optional = manifest("example.consumer", {
      permissions: [permission],
      optionalPermissions: [permission],
    });
    expect(() =>
      manifest("example.consumer", { optionalPermissions: [permission] }),
    ).toThrow(/subset/);
    expect(() =>
      manifest("example.consumer", {
        permissions: [permission],
        optionalPermissions: [permission, permission],
      }),
    ).toThrow();
    expect(manifestFingerprint(optional)).not.toBe(
      manifestFingerprint(required),
    );
    expect(requiredHostCapabilities(optional)["yomni.permissions.optional"]).toBe(
      1,
    );
    const { ["yomni.permissions.optional"]: _removed, ...older } =
      HOST_CAPABILITIES;
    expect(hostCompatibilityIssues(optional, older)).toContain(
      "Unsupported host capability: yomni.permissions.optional@1",
    );
  });

  it.each(["missing", "disabled", "ambiguous"] as const)(
    "keeps a consumer active with a %s optional provider without eager loading",
    async (state) => {
      const host = runtime();
      let context!: PluginContext;
      const load = vi.fn(permissionProvider().load);
      if (state !== "missing") host.add({ ...permissionProvider(), load });
      if (state === "ambiguous")
        host.add(
          source("example", async () => {}, {
            declarations: { provides: { permissions: [definition] } },
          }),
        );
      host.add(
        consumer(async (value) => {
          context = value;
        }),
      );
      const wanted = new Set([
        "example.consumer",
        ...(state === "ambiguous" ? ["example.data", "example"] : []),
      ]);
      try {
        await host.reconcile(wanted, {}, new Set(["example.consumer"]));
        expect(
          host.available("example.consumer"),
          JSON.stringify(host.list()),
        ).toBe(true);
        expect(host.canDemand("example.consumer")).toBe(true);
        expect(context.grantedPermissions.has(permission)).toBe(false);
        expect(host.dependencyPlan().edges).toEqual([]);
        expect(load).not.toHaveBeenCalled();
      } finally {
        await host.close();
      }
    },
  );

  it("does not create recursive availability or mandatory edges for mixed optional permission cycles", async () => {
    const host = runtime();
    const own = (id: string) => ({
      id: `${id}.read`,
      title: "Read",
      description: "Read",
      scope: "global" as const,
    });
    const contexts: PluginContext[] = [];
    for (const [id, other] of [
      ["example.a", "example.b"],
      ["example.b", "example.a"],
    ]) {
      const self = own(id!);
      host.add(
        source(
          id!,
          async (context) => {
            contexts.push(context);
            return { permissions: [self] };
          },
          {
            permissions: [self.id, `${other}.read`],
            optionalPermissions: [`${other}.read`],
            declarations: { provides: { permissions: [self] } },
          },
        ),
      );
    }
    try {
      await host.reconcile(new Set(["example.a", "example.b"]));
      expect(host.available("example.a")).toBe(true);
      expect(host.available("example.b")).toBe(true);
      expect(
        contexts.map((context) => context.grantedPermissions.size),
      ).toEqual([2, 2]);
      expect(host.dependencyPlan().edges).toEqual([]);
    } finally {
      await host.close();
    }
  });

  it("admits an optional service from a provider that requires the consumer's own service and permission", async () => {
    const host = runtime();
    const basePermission = "example.base.read";
    const baseDefinition = { ...definition, id: basePermission };
    const baseContract = { ...contract, contract: "example.base" };
    let context!: PluginContext;
    host.add(
      source(
        "example.base",
        async (value) => {
          context = value;
          return {
            permissions: [baseDefinition],
            services: {
              "example.base.api": {
                ...baseContract,
                methods: {
                  read: {
                    requiredPermissions: [basePermission],
                    call: async () => "base",
                  },
                },
              },
            },
          };
        },
        {
          permissions: [basePermission, permission],
          optionalPermissions: [permission],
          declarations: { provides: { permissions: [baseDefinition] } },
          provides: { "example.base.api": baseContract },
          consumes: {
            extension: {
              ...contract,
              autoBind: true,
              optional: true,
              bindingMode: "dynamic",
            },
          },
        },
      ),
    );
    host.add(
      source(
        "example.data",
        async () => ({
          permissions: [definition],
          services: {
            "example.data.api": {
              ...contract,
              methods: {
                read: {
                  requiredPermissions: [permission],
                  call: async () => "extension",
                },
              },
            },
          },
        }),
        {
          permissions: [basePermission, permission],
          declarations: { provides: { permissions: [definition] } },
          provides: { "example.data.api": contract },
          consumes: { base: { ...baseContract, autoBind: true } },
        },
      ),
    );
    const wanted = new Set(["example.base", "example.data"]);
    try {
      await host.reconcile(wanted);
      expect(host.available("example.base")).toBe(true);
      expect(host.available("example.data")).toBe(true);
      expect(context.grantedPermissions.has(permission)).toBe(true);
      const original = host.serviceHandle("example.base", "extension");
      await expect(original.call("read", {})).resolves.toBe("extension");

      await host.reconcile(new Set(["example.base"]));
      expect(context.signal.aborted).toBe(false);
      expect(context.grantedPermissions.has(permission)).toBe(false);
      expect(() => host.serviceHandle("example.base", "extension")).toThrow();
      await expect(original.call("read", {})).rejects.toThrow();

      await host.reconcile(wanted);
      await expect(
        host.serviceHandle("example.base", "extension").call("read", {}),
      ).resolves.toBe("extension");
      await expect(original.call("read", {})).rejects.toThrow();
    } finally {
      await host.close();
    }
  });

  it("permanently revokes affected old handles, streams, caller snapshots and returned capabilities without restarting the consumer", async () => {
    const host = runtime();
    let context!: PluginContext;
    let activations = 0;
    let subscriptionCount = 0;
    const protectedContract = { ...contract, contract: "example.protected" };
    host.add(permissionProvider());
    host.add(
      source(
        "example.inspect",
        async () => ({
          services: {
            "example.inspect.api": {
              ...contract,
              methods: { capture: { call: async (_input, call) => call } },
            },
            "example.inspect.protected": {
              ...protectedContract,
              methods: {
                capture: {
                  requiredPermissions: [permission],
                  call: async (_input, call) => call,
                },
              },
              events: {
                changed: {
                  requiredPermissions: [permission],
                  subscribe: () => {
                    ++subscriptionCount;
                    return () => {
                      --subscriptionCount;
                    };
                  },
                },
              },
            },
          },
        }),
        {
          permissions: [permission],
          optionalPermissions: [permission],
          provides: {
            "example.inspect.api": contract,
            "example.inspect.protected": protectedContract,
          },
        },
      ),
    );
    host.add(
      consumer(
        async (value) => {
          context = value;
          ++activations;
        },
        {
          consumes: {
            inspect: { ...contract, autoBind: true },
            protected: {
              ...protectedContract,
              autoBind: true,
              optional: true,
              bindingMode: "dynamic",
            },
          },
        },
      ),
    );
    const all = new Set([
      "example.data",
      "example.inspect",
      "example.consumer",
    ]);
    const without = new Set(["example.inspect", "example.consumer"]);
    try {
      await host.reconcile(all, {}, without);
      const beforeGrant = context.services!.inspect!;
      const initial = (await beforeGrant.call(
        "capture",
        {},
      )) as ServiceCallContext;
      expect(initial.callerAuthority!.grantedPermissions).toEqual([]);
      await host.demand("example.data");
      expect(context.grantedPermissions.has(permission)).toBe(true);
      const old = context.services!.protected!;
      const captured = (await old.call("capture", {})) as ServiceCallContext;
      const subscription = old.subscribe("changed");
      const waiting = subscription.next().then(
        () => false,
        () => true,
      );
      expect(captured.signal.aborted).toBe(true); // The RPC has ended.
      expect(captured.authorizationSignal!.aborted).toBe(false);
      expect(captured.callerAuthority!.available()).toBe(true);
      expect(captured.callerAuthority!.grantedPermissions).toEqual([
        permission,
      ]);
      await host.reconcile(without);
      expect(await waiting).toBe(true);
      expect(subscriptionCount).toBe(0);
      expect(captured.authorizationSignal!.aborted).toBe(true);
      expect(captured.callerAuthority!.signal.aborted).toBe(true);
      expect(captured.callerAuthority!.available()).toBe(false);
      expect(captured.ownerSignal!.aborted).toBe(false);
      expect(context.signal.aborted).toBe(false);
      expect(host.available("example.consumer")).toBe(true);
      expect(context.grantedPermissions.has(permission)).toBe(false);
      expect(activations).toBe(1);
      await beforeGrant.call("capture", {}); // A handle which never held P remains usable.
      await expect(old.call("capture", {})).rejects.toThrow();
      await host.reconcile(all);
      expect(context.grantedPermissions.has(permission)).toBe(true);
      expect(activations).toBe(1);
      await expect(old.call("capture", {})).rejects.toThrow();
      expect(captured.callerAuthority!.available()).toBe(false);
      const fresh = (await context.services!.protected!.call(
        "capture",
        {},
      )) as ServiceCallContext;
      expect(fresh.callerAuthority!.available()).toBe(true);
      expect(fresh.authorizationSignal!.aborted).toBe(false);
      expect(fresh.callerAuthority!.signal).not.toBe(
        captured.callerAuthority!.signal,
      );
    } finally {
      await host.close();
    }
  });

  it("revokes captured grants on permission-owner ambiguity even when the old provider remains active", async () => {
    const host = runtime();
    let context!: PluginContext;
    host.add(
      source("example.data", async () => ({ permissions: [definition] }), {
        declarations: { provides: { permissions: [definition] } },
      }),
    );
    host.add(
      source(
        "example.inspect",
        async () => ({
          services: {
            "example.inspect.api": {
              ...contract,
              methods: {
                capture: {
                  requiredPermissions: [permission],
                  call: async (_input, call) => call,
                },
              },
            },
          },
        }),
        {
          permissions: [permission],
          optionalPermissions: [permission],
          provides: { "example.inspect.api": contract },
        },
      ),
    );
    host.add(
      consumer(
        async (value) => {
          context = value;
        },
        { consumes: { inspect: { ...contract, autoBind: true } } },
      ),
    );
    const all = new Set([
      "example.data",
      "example.inspect",
      "example.consumer",
    ]);
    try {
      await host.reconcile(new Set(["example.data"]));
      await host.reconcile(all);
      const old = context.services!.inspect!;
      const captured = (await old.call("capture", {})) as ServiceCallContext;
      const providerGeneration = context
        .catalog!.list()
        .find((entry) => entry.manifest.id === "example.data")!.generation;
      const duplicate = vi.fn(async () => ({}));
      host.add(
        source("example", duplicate, {
          declarations: { provides: { permissions: [definition] } },
        }),
      );
      await host.reconcile(new Set([...all, "example"]), {}, all);
      expect(host.available("example.data")).toBe(true);
      expect(host.available("example.consumer")).toBe(true);
      expect(captured.ownerSignal!.aborted).toBe(false);
      expect(captured.authorizationSignal!.aborted).toBe(true);
      expect(context.grantedPermissions.has(permission)).toBe(false);
      expect(
        context
          .catalog!.list()
          .find((entry) => entry.manifest.id === "example.data")!.generation,
      ).toBe(providerGeneration);
      expect(duplicate).not.toHaveBeenCalled();
      await expect(old.call("capture", {})).rejects.toThrow();
      await host.remove("example");
      await host.reconcile(all);
      expect(context.grantedPermissions.has(permission)).toBe(true);
      await expect(old.call("capture", {})).rejects.toThrow();
      expect(
        (
          (await context.services!.inspect!.call(
            "capture",
            {},
          )) as ServiceCallContext
        ).authorizationSignal!.aborted,
      ).toBe(false);
    } finally {
      await host.close();
    }
  });

  it("withdraws a provider's protected methods when its own optional grant is lost", async () => {
    const host = runtime();
    let provider!: PluginContext;
    let client!: PluginContext;
    let calls = 0;
    host.add(permissionProvider());
    host.add(
      source(
        "example.inspect",
        async (context) => {
          provider = context;
          return {
            services: {
              "example.inspect.api": {
                ...contract,
                methods: {
                  read: {
                    requiredPermissions: [permission],
                    call: async () => ++calls,
                  },
                },
              },
            },
          };
        },
        {
          permissions: [permission],
          optionalPermissions: [permission],
          provides: { "example.inspect.api": contract },
        },
      ),
    );
    host.add(
      consumer(
        async (context) => {
          client = context;
        },
        {
          consumes: {
            inspect: {
              ...contract,
              autoBind: true,
              optional: true,
              bindingMode: "dynamic",
            },
          },
        },
      ),
    );
    const all = new Set([
      "example.data",
      "example.inspect",
      "example.consumer",
    ]);
    try {
      await host.reconcile(all);
      const old = client.services!.inspect!;
      expect(await old.call("read", {})).toBe(1);
      await host.reconcile(new Set(["example.inspect", "example.consumer"]));
      expect(host.available("example.inspect")).toBe(true);
      expect(provider.grantedPermissions.has(permission)).toBe(false);
      expect(client.services!.inspect).toBeUndefined();
      expect(() =>
        host.services.hostHandle(
          { provider: "example.inspect", service: "example.inspect.api" },
          contract,
        ),
      ).toThrow(/permission/i);
      await expect(old.call("read", {})).rejects.toThrow();
      expect(calls).toBe(1);
      await host.reconcile(all);
      await expect(old.call("read", {})).rejects.toThrow();
      expect(await client.services!.inspect!.call("read", {})).toBe(2);
    } finally {
      await host.close();
    }
  });

  it("keeps required permission failures blocking and preserves real completion-lease writes across a graph drain", async () => {
    const host = runtime();
    let handle!: ServiceHandle;
    const writes: number[] = [];
    host.add(permissionProvider());
    host.add(
      source(
        "example.inspect",
        async () => ({
          services: {
            "example.inspect.api": {
              ...contract,
              methods: {
                write: {
                  requiredPermissions: [permission],
                  call: async () => {
                    writes.push(1);
                  },
                },
              },
            },
          },
        }),
        {
          permissions: [permission],
          provides: { "example.inspect.api": contract },
        },
      ),
    );
    host.add(
      consumer(
        async (context) => {
          handle = context.services!.inspect!;
          context.lifetime.finalize(async () => {
            await handle.call("write", {});
          });
        },
        { consumes: { inspect: { ...contract, autoBind: true } } },
      ),
    );
    try {
      await host.reconcile(new Set(["example.consumer", "example.inspect"]));
      expect(host.available("example.consumer")).toBe(false);
      expect(
        host.list().find((entry) => entry.manifest.id === "example.inspect")!
          .error,
      ).toContain("Enable dependency");
      await host.reconcile(
        new Set(["example.data", "example.consumer", "example.inspect"]),
      );
      expect(
        host.available("example.consumer"),
        JSON.stringify(host.list()),
      ).toBe(true);
      await host.close();
      expect(writes).toEqual([1]);
      expect(
        host.list().every((entry) => !entry.error?.includes("cleanup")),
      ).toBe(true);
    } finally {
      await host.close();
    }
  });
  it("retains completion subscriptions for terminal emissions from pre-existing normal continuations during graph drain", async () => {
    const host = runtime();
    let trigger!: () => void;
    const triggered = new Promise<void>((resolve) => {
      trigger = resolve;
    });
    let observed!: () => void;
    const terminal = new Promise<void>((resolve) => {
      observed = resolve;
    });
    let emit!: (value: unknown) => void;
    let subscriptionContext!: ServiceCallContext;
    let observing!: Promise<void>;
    const received: unknown[] = [];
    host.add(permissionProvider());
    host.add(
      source(
        "example.inspect",
        async (context) => {
          // Created outside any finalization ALS; this is how already-running work settles.
          void triggered.then(() => emit("cancelled"));
          context.lifetime.finalize(async () => {
            trigger();
            await terminal;
          });
          return {
            services: {
              "example.inspect.api": {
                ...contract,
                methods: {
                  read: {
                    requiredPermissions: [permission],
                    call: async () => 1,
                  },
                },
                events: {
                  terminal: {
                    requiredPermissions: [permission],
                    completion: true,
                    subscribe: (listener, scope) => {
                      emit = listener;
                      subscriptionContext = scope;
                      return () => {};
                    },
                  },
                },
              },
            },
          };
        },
        {
          permissions: [permission],
          provides: { "example.inspect.api": contract },
        },
      ),
    );
    host.add(
      source(
        "example.consumer",
        async (context) => {
          const channel = context.services!.inspect!.subscribe("terminal", {
            signal: context.lifetime.revokedSignal,
          });
          observing = (async () => {
            for await (const value of channel) {
              received.push(value);
              observed();
            }
          })().catch((error) => {
            if (!context.lifetime.revokedSignal.aborted) throw error;
          });
          context.lifetime.finalize(() => terminal);
        },
        {
          permissions: [permission],
          consumes: { inspect: { ...contract, autoBind: true } },
        },
      ),
    );
    try {
      await host.reconcile(
        new Set(["example.data", "example.inspect", "example.consumer"]),
      );
      const closing = host.close();
      await terminal;
      expect(subscriptionContext.callerAuthority!.signal.aborted).toBe(false);
      expect(subscriptionContext.callerAuthority!.available()).toBe(true);
      await closing;
      await observing;
      expect(received).toEqual(["cancelled"]);
      expect(host.list().every((entry) => entry.state !== "error")).toBe(true);
    } finally {
      await host.close();
    }
  });
  it("revokes an active consumer's protected completion channel at optional-provider quiesce without waiting for its drain", async () => {
    const host = runtime();
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let entered!: () => void;
    const draining = new Promise<void>((resolve) => {
      entered = resolve;
    });
    host.add(
      source(
        "example.data",
        async (context) => {
          context.lifetime.finalize(async () => {
            entered();
            await gate;
          });
          return { permissions: [definition] };
        },
        {
          permissions: [permission],
          declarations: { provides: { permissions: [definition] } },
        },
      ),
    );
    host.add(
      source(
        "example.inspect",
        async () => ({
          services: {
            "example.inspect.api": {
              ...contract,
              methods: {},
              events: {
                terminal: {
                  requiredPermissions: [permission],
                  completion: true,
                  subscribe: () => () => {},
                },
              },
            },
          },
        }),
        {
          permissions: [permission],
          optionalPermissions: [permission],
          provides: { "example.inspect.api": contract },
        },
      ),
    );
    let context!: PluginContext;
    host.add(
      consumer(
        async (value) => {
          context = value;
        },
        { consumes: { inspect: { ...contract, autoBind: true } } },
      ),
    );
    try {
      await host.reconcile(new Set(["example.data"]));
      await host.reconcile(
        new Set(["example.data", "example.inspect", "example.consumer"]),
      );
      const channel = context.services!.inspect!.subscribe("terminal");
      const waiting = channel.next().then(
        () => false,
        () => true,
      );
      const stopping = host.reconcile(
        new Set(["example.inspect", "example.consumer"]),
      );
      await draining;
      expect(await waiting).toBe(true);
      expect(context.signal.aborted).toBe(false);
      expect(host.available("example.consumer")).toBe(true);
      finish();
      await stopping;
    } finally {
      finish();
      await host.close();
    }
  });
});
