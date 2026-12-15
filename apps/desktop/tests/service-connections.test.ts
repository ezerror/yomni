import { describe, expect, it, vi } from "vitest";
import { ToolRegistry } from "@yomni/tool-runtime";
import { AgentPluginRuntime as PluginRuntime } from "@yomni/agent-host";
import { parsePluginManifest, type PluginSource } from "@yomni/plugin-host";
import type {
  PluginManifest,
  PluginServiceRequirement,
  PluginStatus,
  ServiceHandle,
} from "@yomni/contracts";
import { collectPluginAccess } from "@yomni/ui/plugin-access-catalog";
import { PluginService } from "../src/main/plugins/plugin-service";
import { currentServiceHandle } from "../src/main/plugins/current-service-handle";

const contract = "example.records";
const manifest = (id: string, extra: Partial<PluginManifest> = {}) =>
  parsePluginManifest({
    id,
    apiVersion: 1,
    version: "1.0.0",
    name: id,
    main: "index.js",
    permissions: [],
    declarations: {},
    ...extra,
  });
function fixture(requirement: Partial<PluginServiceRequirement> = {}) {
  const disabled = new Set<string>();
  const runtime = new PluginRuntime(
    new ToolRegistry(),
    (id) => !disabled.has(id),
    async () => "unused",
  );
  const invoke = vi.fn(async (id: string) => id);
  let fail = false;
  let services: Readonly<Record<string, ServiceHandle>> | undefined;
  const addProvider = (
    id: string,
    offer = { contract, apiVersion: 1 },
    permission = false,
  ) => {
    const source: PluginSource = {
      manifest: manifest(id, {
        permissions: permission ? ["yomni.storage.read"] : [],
        provides: { [id + ".records"]: offer },
        declarations: {
          provides: {
            access: [
              {
                id: id + ".list",
                title: id + " records",
                description: "Read records",
                effect: "read",
                scope: "project",
                target: {
                  kind: "service-method",
                  contract: offer.contract,
                  operation: "list",
                },
              },
            ],
          },
        },
      }),
      load: async () => ({
        activate: async () => {
          if (fail && id === "example.a")
            throw new Error("private startup failure");
          return {
            services: {
              [id + ".records"]: {
                ...offer,
                methods: {
                  list: {
                    requiredPermissions: permission ? ["yomni.storage.read"] : [],
                    call: () => invoke(id),
                  },
                },
              },
            },
          };
        },
      }),
    };
    runtime.add(source);
    return source;
  };
  const consumer = manifest("example.consumer", {
    consumes: {
      records: { contract, apiVersion: 1, optional: true, ...requirement },
    },
  });
  runtime.add({
    manifest: consumer,
    load: async () => ({
      activate: async (context) => {
        services = context.services;
      },
    }),
  });
  const bind = (id = "example.a", service = id + ".records") => ({
    [consumer.id]: { records: { provider: id, service } },
  });
  const snapshot = (project?: string, granted?: (id: string) => boolean) =>
    runtime.serviceConnections(consumer.id, project, granted)[0]!;
  const reconcile = (
    ids = ["example.a", "example.b", consumer.id],
    bindings = bind(),
  ) => runtime.reconcile(new Set(ids), bindings);
  return {
    runtime,
    consumer,
    disabled,
    addProvider,
    bind,
    snapshot,
    reconcile,
    invoke,
    set fail(value: boolean) {
      fail = value;
    },
    get handle() {
      return services?.records;
    },
  };
}

describe("runtime service connection diagnostics", () => {
  it("shares the first backend activation between declarative UI calls while preserving bindings and caller cancellation", async () => {
    const owner = "example.presentation";
    const source = {
      manifest: {
        declarativeUi: true,
        consumes: {
          records: { contract, apiVersion: 1, transport: "clone" },
          private: { contract, apiVersion: 1, transport: "reference" },
        },
      },
    };
    let active = false;
    let release!: () => void;
    const demand = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = () => {
            active = true;
            resolve();
          };
        }),
    );
    const presentation = new AbortController();
    const handle = { call: vi.fn() };
    const runtime = {
      available: () => active,
      presentationSignal: () => presentation.signal,
      selectService: vi.fn(async () => handle),
      serviceHandle: vi.fn(() => handle),
    };
    const plugins = Object.assign(Object.create(PluginService.prototype), {
      options: {},
      runtime,
      sources: new Map([[owner, source]]),
      presentationStarts: new WeakMap(),
      demand,
    }) as PluginService;
    const cancelled = new AbortController();
    await expect(
      plugins.frontendServiceHandle(owner, "private"),
    ).rejects.toThrow("declared data service");
    expect(demand).not.toHaveBeenCalled();
    const abandoned = plugins.frontendServiceHandle(owner, "records", {
      signal: cancelled.signal,
    });
    const scope = { projectId: "other-project", sessionId: "session-1" };
    const binding = {
      provider: "example.provider",
      service: "example.provider.records",
    };
    const selected = plugins.frontendServiceHandle(
      owner,
      "records",
      scope,
      binding,
    );
    const bound = plugins.frontendServiceHandle(owner, "records", scope);
    expect(demand).toHaveBeenCalledOnce();
    expect(runtime.selectService).not.toHaveBeenCalled();
    expect(runtime.serviceHandle).not.toHaveBeenCalled();
    cancelled.abort(new Error("view closed"));
    await expect(abandoned).rejects.toThrow("view closed");
    release();
    await expect(selected).resolves.toBe(handle);
    await expect(bound).resolves.toBe(handle);
    expect(runtime.selectService).toHaveBeenCalledWith(
      owner,
      "records",
      binding,
      scope,
    );
    expect(runtime.serviceHandle).toHaveBeenCalledExactlyOnceWith(
      owner,
      "records",
      scope.projectId,
    );
  });
  it("starts a selected optional provider through the shared frontend and native admission", async () => {
    const f = fixture({ autoBind: true, bindingMode: "dynamic" });
    const provider = f.addProvider("example.a");
    const selected = new Set(["example.a", f.consumer.id]);
    const start = () =>
      f.runtime.reconcile(selected, f.bind(), new Set([f.consumer.id]));
    const demand = vi.fn((id: string) => f.runtime.demand(id));
    const plugins = Object.assign(Object.create(PluginService.prototype), {
      options: {},
      runtime: f.runtime,
      sources: new Map([[f.consumer.id, { manifest: f.consumer }]]),
      demand,
    }) as PluginService;
    try {
      await start();
      expect(f.runtime.available(f.consumer.id)).toBe(true);
      const deferred = f.snapshot();
      expect(deferred).toMatchObject({
        state: "provider-deferred",
        binding: f.bind()[f.consumer.id]!.records,
      });
      const catalog = collectPluginAccess(
        f.consumer,
        [
          {
            manifest: provider.manifest,
            effectiveEnabled: true,
            granted: true,
          } as unknown as PluginStatus,
        ],
        {
          manifest: f.consumer,
          effectiveEnabled: true,
          granted: true,
          serviceConnections: [deferred],
        } as unknown as PluginStatus,
      );
      expect(catalog.requested[0]).toMatchObject({
        providerId: "example.a",
        connection: deferred,
        state: "provider-ready",
      });
      expect(demand).not.toHaveBeenCalled();
      const handle = await plugins.frontendServiceHandle(
        f.consumer.id,
        "records",
      );
      expect(await handle.call("list", {})).toBe("example.a");
      expect(f.snapshot().state).toBe("connected");
      expect(demand).toHaveBeenCalledOnce();

      await f.runtime.reconcile(new Set([f.consumer.id]), f.bind());
      await expect(
        plugins.frontendServiceHandle(f.consumer.id, "records"),
      ).rejects.toThrow();
      expect(demand).toHaveBeenCalledOnce();

      await start();
      expect(f.snapshot().state).toBe("provider-deferred");
      const native = await plugins.admitNativeServiceHandle(
        f.consumer.id,
        "records",
      );
      expect(await native.call("list", {})).toBe("example.a");
      expect(demand).toHaveBeenCalledTimes(2);
    } finally {
      await f.runtime.close();
    }
  });
  it.each(["request", "consumer"] as const)(
    "cancels native admission when its %s ends while a shared provider is loading",
    async (ended) => {
      const f = fixture({ autoBind: true, bindingMode: "dynamic" });
      const provider = f.addProvider("example.a");
      const load = provider.load;
      let release!: () => void;
      let entered!: () => void;
      const loading = new Promise<void>((resolve) => {
        release = resolve;
      });
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      provider.load = async () => {
        entered();
        await loading;
        return load();
      };
      const other = manifest("example.other", {
        consumes: f.consumer.consumes!,
      });
      f.runtime.add({
        manifest: other,
        load: async () => ({ activate: async () => {} }),
      });
      const selected = new Set(["example.a", f.consumer.id, other.id]);
      const bindings = {
        ...f.bind(),
        [other.id]: f.bind()[f.consumer.id]!,
      };
      const plugins = Object.assign(Object.create(PluginService.prototype), {
        options: {},
        runtime: f.runtime,
        sources: new Map([
          [f.consumer.id, { manifest: f.consumer }],
          [other.id, { manifest: other }],
        ]),
        demand: (id: string) => f.runtime.demand(id),
      }) as PluginService;
      const native = (owner: string) =>
        currentServiceHandle(
          () => plugins.serviceHandle(owner, "records"),
          (scope) =>
            plugins.admitNativeServiceHandle(owner, "records", scope?.signal),
        );
      const request = new AbortController();
      let pending: Promise<unknown> | undefined;
      let surviving: Promise<unknown> | undefined;
      try {
        await f.runtime.reconcile(
          selected,
          bindings,
          new Set([f.consumer.id, other.id]),
        );
        const lifetime = f.runtime.lifetime(f.consumer.id);
        pending = native(f.consumer.id).call(
          "list",
          {},
          {
            signal: request.signal,
          },
        );
        const rejected = expect(pending).rejects.toThrow(
          ended === "request" ? "request ended" : "consumer closed",
        );
        await started;
        surviving = native(other.id).call("list", {});
        if (ended === "request") request.abort(new Error("request ended"));
        else await lifetime.dispose(new Error("consumer closed"));
        await rejected;
        expect(f.runtime.available("example.a")).toBe(false);
        expect(f.invoke).not.toHaveBeenCalled();
        release();
        await expect(surviving).resolves.toBe("example.a");
        expect(f.invoke).toHaveBeenCalledOnce();
      } finally {
        release();
        await Promise.allSettled([pending, surviving]);
        await f.runtime.close();
      }
    },
  );
  it("reports the selected provider among several candidates and projects the same facts into details", async () => {
    const f = fixture();
    const a = f.addProvider("example.a");
    const b = f.addProvider("example.b");
    await f.reconcile();
    const snapshot = f.snapshot();
    expect(snapshot).toMatchObject({
      state: "connected",
      binding: f.bind()[f.consumer.id]!.records,
      restartRequired: false,
    });
    expect(f.invoke).not.toHaveBeenCalled();
    expect(await f.handle!.call("list", {})).toBe("example.a");
    const installed = [a, b].map(
      ({ manifest }) =>
        ({
          manifest,
          effectiveEnabled: true,
          granted: true,
        }) as unknown as PluginStatus,
    );
    const catalog = collectPluginAccess(f.consumer, installed, {
      manifest: f.consumer,
      granted: true,
      effectiveEnabled: true,
      serviceConnections: [snapshot],
    } as unknown as PluginStatus);
    expect(catalog.requested).toHaveLength(1);
    expect(catalog.requested[0]).toMatchObject({
      providerId: "example.a",
      connection: snapshot,
      state: "provider-ready",
    });
    Reflect.set(snapshot.binding!, "provider", "tampered");
    expect(f.snapshot().binding!.provider).toBe("example.a");
    await f.runtime.close();
  });
  it("keeps the current static provider when new configuration is pending", async () => {
    const f = fixture();
    f.addProvider("example.a");
    f.addProvider("example.b");
    await f.reconcile();
    await f.reconcile(undefined, f.bind("example.b"));
    expect(await f.handle!.call("list", {})).toBe("example.a");
    expect(f.snapshot()).toMatchObject({
      state: "connected",
      restartRequired: true,
      binding: { provider: "example.a" },
      pendingBinding: { provider: "example.b" },
    });
    await f.runtime.close();
    await f.reconcile(undefined, f.bind("example.b"));
    expect(await f.handle!.call("list", {})).toBe("example.b");
    expect(f.snapshot()).toMatchObject({
      state: "connected",
      restartRequired: false,
      binding: { provider: "example.b" },
    });
    await f.runtime.close();
  });
  it("does not substitute another provider when the selected provider is disabled application-wide", async () => {
    const f = fixture();
    f.addProvider("example.a");
    f.addProvider("example.b");
    await f.reconcile();
    f.disabled.add("example.a");
    expect(f.snapshot("p")).toMatchObject({
      state: "provider-disabled",
      binding: { provider: "example.a" },
    });
    await expect(
      f.handle!.call("list", null, { projectId: "p" }),
    ).rejects.toThrow();
    expect(f.snapshot("other").state).toBe("provider-disabled");
    expect(f.snapshot(undefined, (id) => id !== "example.a").state).toBe(
      "provider-unapproved",
    );
    await f.runtime.close();
  });
  it.each([
    ["provider-missing", "absent", undefined, undefined],
    ["service-missing", "example.a", "example.a.absent", undefined],
    [
      "contract-mismatch",
      "example.a",
      undefined,
      { contract: "example.other", apiVersion: 1 },
    ],
    ["version-mismatch", "example.a", undefined, { contract, apiVersion: 2 }],
    [
      "transport-mismatch",
      "example.a",
      undefined,
      { contract, apiVersion: 1, transport: "reference" },
    ],
  ] as const)(
    "explains %s without executing the service",
    async (state, id, service, offer) => {
      const f = fixture();
      f.addProvider("example.a", offer);
      await f.reconcile(["example.a", f.consumer.id], f.bind(id, service));
      expect(f.snapshot()).toMatchObject({ state, binding: { provider: id } });
      expect(f.handle).toBeUndefined();
      expect(f.invoke).not.toHaveBeenCalled();
      if (state === "version-mismatch")
        expect(f.snapshot().offeredVersion).toBe(2);
      expect(f.runtime.available(f.consumer.id)).toBe(true);
      await f.runtime.close();
    },
  );
  it("distinguishes permissions, startup failure and a provider that has not started", async () => {
    const f = fixture();
    f.addProvider("example.a", undefined, true);
    await f.reconcile(["example.a", f.consumer.id]);
    expect(f.snapshot().state).toBe("permission-denied");
    await f.runtime.close();
    const failed = fixture();
    failed.addProvider("example.a");
    failed.fail = true;
    await failed.reconcile(["example.a", failed.consumer.id]);
    expect(failed.snapshot().state).toBe("provider-error");
    expect(JSON.stringify(failed.snapshot())).not.toContain(
      "private startup failure",
    );
    await failed.runtime.close();
    const idle = fixture();
    idle.addProvider("example.a");
    await idle.reconcile([idle.consumer.id]);
    expect(idle.snapshot().state).toBe("provider-unavailable");
    await idle.runtime.close();
  });
  it.each([false, true])(
    "handles provider restart according to dynamic=%s",
    async (dynamic) => {
      const f = fixture(
        dynamic ? { bindingMode: "dynamic", autoBind: true } : {},
      );
      f.addProvider("example.a");
      await f.reconcile(["example.a", f.consumer.id]);
      const old = f.handle!;
      await f.reconcile([f.consumer.id]);
      await f.reconcile(["example.a", f.consumer.id]);
      await expect(old.call("list", {})).rejects.toThrow();
      expect(f.snapshot().state).toBe(
        dynamic ? "connected" : "restart-required",
      );
      if (dynamic) expect(await f.handle!.call("list", {})).toBe("example.a");
      await f.runtime.close();
    },
  );
  it("requires a reconnect when a static optional handle was absent at activation", async () => {
    const f = fixture();
    f.addProvider("example.a");
    f.fail = true;
    await f.reconcile(["example.a", f.consumer.id]);
    expect(f.handle).toBeUndefined();
    f.fail = false;
    await f.reconcile(["example.a", f.consumer.id]);
    expect(f.handle).toBeUndefined();
    expect(f.snapshot().state).toBe("restart-required");
    await f.runtime.close();
    await f.reconcile(["example.a", f.consumer.id]);
    expect(await f.handle!.call("list", {})).toBe("example.a");
    expect(f.snapshot().state).toBe("connected");
    await f.runtime.close();
  });
  it("requires selection for ambiguous auto bindings and never auto-selects without opt-in", async () => {
    for (const autoBind of [true, false]) {
      const f = fixture({ autoBind });
      f.addProvider("example.a");
      f.addProvider("example.b");
      await f.reconcile(undefined, {});
      expect(f.snapshot()).toMatchObject({
        state: autoBind ? "binding-ambiguous" : "binding-missing",
      });
      expect(f.snapshot().binding).toBeUndefined();
      expect(f.handle).toBeUndefined();
      await f.runtime.close();
    }
  });
});
