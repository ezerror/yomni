import { expect, it, vi } from "vitest";
import { parsePluginManifest, PluginRuntime, type PluginSource } from "@yomni/plugin-host";
import type { PluginSlotRequest, PluginSlotSnapshot } from "@yomni/contracts";
import type {
  PluginContext,
  PluginManifest,
  PluginModule,
  ServiceHandle,
} from "@yomni/contracts/plugin";

const records = { contract: "example.records", apiVersion: 1 } as const;
const suggestions = { contract: "example.suggestions", apiVersion: 1 } as const;
const empty = () => new Set<string>();
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function harness(enabled: (id: string) => boolean = () => true) {
  const storage = vi.fn(async (_id: string) => "fixture-storage");
  const runtime = new PluginRuntime([], enabled, storage);
  const add = (
    id: string,
    manifest: Partial<PluginManifest> = {},
    module: PluginModule = { activate: async () => {} },
    assets?: Pick<PluginSource, "readFrontend" | "verify">,
  ) => {
    const load = vi.fn(async () => module);
    runtime.add({
      manifest: parsePluginManifest({
        id,
        name: id,
        version: "1.0.0",
        apiVersion: 1,
        main: "embedded",
        permissions: [],
        declarations: {},
        ...manifest,
      }),
      load,
      ...assets,
    });
    return load;
  };
  return { runtime, storage, add };
}

it("starts only the configured provider when a backend opens an on-demand alias", async () => {
  const { runtime, add } = harness();
  const binding = (provider: string) => ({
    provider,
    service: provider + ".records",
  });
  const provider = (id: string) => {
    const { service } = binding(id);
    return add(
      id,
      { provides: { [service]: records } },
      {
        activate: async () => ({
          services: {
            [service]: {
              ...records,
              methods: { read: { call: async () => id } },
            },
          },
        }),
      },
    );
  };
  const preferred = "example.preferred";
  const alternate = "example.alternate";
  const consumer = "example.consumer";
  const preferredLoad = provider(preferred);
  const alternateLoad = provider(alternate);
  let open: PluginContext["selectService"];
  add(
    consumer,
    {
      consumes: {
        records: {
          ...records,
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
          activation: "on-demand",
        },
      },
    },
    {
      activate: async (host) => {
        open = host.selectService;
      },
    },
  );
  const configured = { [consumer]: { records: binding(preferred) } };
  const startup = new Set([consumer]);
  try {
    await runtime.reconcile(
      new Set([consumer, preferred, alternate]),
      configured,
      startup,
    );
    expect(preferredLoad).not.toHaveBeenCalled();
    expect(alternateLoad).not.toHaveBeenCalled();
    await expect(
      open!("records", undefined, { signal: AbortSignal.abort() }),
    ).rejects.toThrow();
    expect(preferredLoad).not.toHaveBeenCalled();
    const first = await open!("records", undefined);
    expect(await first.call("read", {})).toBe(preferred);
    expect(alternateLoad).not.toHaveBeenCalled();
    await runtime.reconcile(new Set([consumer, alternate]), configured, startup);
    await expect(first.call("read", {})).rejects.toThrow();
    await expect(open!("records", undefined)).rejects.toThrow();
    expect(alternateLoad).not.toHaveBeenCalled();
  } finally {
    await runtime.close();
  }
});

it("keeps selected plugin metadata available without loading code or opening storage for an empty startup", async () => {
  const f = harness();
  const load = f.add("example.page");
  await f.runtime.reconcile(new Set(["example.page"]), undefined, empty());
  expect(f.runtime.list()).toEqual([
    expect.objectContaining({
      manifest: expect.objectContaining({ id: "example.page" }),
      state: "inactive",
    }),
  ]);
  expect(f.runtime.dependencyPlan().order).toContain("example.page");
  expect(load).not.toHaveBeenCalled();
  expect(f.storage).not.toHaveBeenCalled();
  await f.runtime.close();
  expect(load).not.toHaveBeenCalled();
  expect(f.storage).not.toHaveBeenCalled();
});

it("demands only the required service and package closure while selected optional providers stay dormant", async () => {
  const f = harness();
  const activated: string[] = [];
  let context!: PluginContext;
  const base = f.add(
    "example.base",
    {},
    {
      activate: async () => {
        activated.push("base");
      },
    },
  );
  const provider = f.add(
    "example.storage",
    {
      dependencies: [{ id: "example.base", version: "1.0.0" }],
      provides: { "example.storage.records": records },
    },
    {
      activate: async () => {
        activated.push("storage");
        return {
          services: {
            "example.storage.records": {
              ...records,
              methods: { read: { call: async () => ({ value: "saved" }) } },
            },
          },
        };
      },
    },
  );
  const optional = f.add(
    "example.optional",
    {
      provides: { "example.optional.suggestions": suggestions },
    },
    {
      activate: async () => ({
        services: {
          "example.optional.suggestions": {
            ...suggestions,
            methods: { list: { call: async () => [] } },
          },
        },
      }),
    },
  );
  const optionalPackage = f.add("example.optional-package");
  f.add(
    "example.page",
    {
      dependencies: [
        { id: "example.optional-package", version: "1.0.0", optional: true },
      ],
      consumes: {
        records: { ...records, autoBind: true },
        suggestions: { ...suggestions, autoBind: true, optional: true },
      },
    },
    {
      activate: async (activation) => {
        context = activation;
        activated.push("page");
      },
    },
  );
  await f.runtime.reconcile(
    new Set([
      "example.base",
      "example.storage",
      "example.optional",
      "example.optional-package",
      "example.page",
    ]),
    undefined,
    empty(),
  );
  await f.runtime.demand("example.page");
  expect(activated).toEqual(["base", "storage", "page"]);
  expect(base).toHaveBeenCalledOnce();
  expect(provider).toHaveBeenCalledOnce();
  expect(optional).not.toHaveBeenCalled();
  expect(optionalPackage).not.toHaveBeenCalled();
  expect(context.services?.suggestions).toBeUndefined();
  await expect(context.services!.records!.call("read", {})).resolves.toEqual({
    value: "saved",
  });
  expect(f.storage.mock.calls.map(([id]) => id)).toEqual([
    "example.base",
    "example.storage",
    "example.page",
  ]);
  await f.runtime.close();
});

it("starts declared startup roots without eagerly activating the remaining selected plugins", async () => {
  const f = harness();
  const root = f.add("example.entry");
  const later = f.add("example.later");
  await f.runtime.reconcile(
    new Set(["example.entry", "example.later"]),
    undefined,
    new Set(["example.entry"]),
  );
  expect(root).toHaveBeenCalledOnce();
  expect(later).not.toHaveBeenCalled();
  expect(f.runtime.available("example.entry")).toBe(true);
  expect(f.runtime.available("example.later")).toBe(false);
  await f.runtime.demand("example.later");
  expect(later).toHaveBeenCalledOnce();
  await f.runtime.close();
});

it("starts the declared window first, admits mounted contributions, then finishes background roots once", async () => {
  const f = harness();
  const kind = {
    id: "example.window.view",
    version: 1,
    mode: "data" as const,
    contextSchema: { type: "object" },
    contentSchema: { type: "object" },
  };
  const ref = { id: kind.id, version: 1 };
  const main = { id: "example.window.main", version: 1, kind: ref };
  const nested = { id: "example.front.panel", version: 1, kind: ref };
  const view = {
    id: "example.front.view",
    target: { slot: main.id, version: 1 },
    content: {},
  };
  const panel = {
    id: "example.panel.view",
    target: { slot: nested.id, version: 1 },
    content: {},
  };
  const loadRoot = f.add(
    "example.window",
    {
      contributions: ["kinds", "slots"],
      declarations: { provides: { kinds: [kind], slots: [main] } },
    },
    { activate: async () => ({ kinds: [kind], slots: [main] }) },
  );
  const base = f.add("example.base");
  const getRecords = vi.fn(async () => ({}));
  const loadRecords = f.add(
    "example.records-provider",
    { provides: { "example.records-provider.read": records } },
    {
      activate: async () => ({
        services: {
          "example.records-provider.read": {
            ...records,
            methods: { read: { call: getRecords } },
          },
        },
      }),
    },
  );
  const loadSuggestions = f.add(
    "example.suggestions-provider",
    { provides: { "example.suggestions-provider.list": suggestions } },
    {
      activate: async () => ({
        services: {
          "example.suggestions-provider.list": {
            ...suggestions,
            methods: { list: { call: async () => [] } },
          },
        },
      }),
    },
  );
  const loadFront = f.add(
    "example.front",
    {
      dependencies: [{ id: "example.base", version: "1.0.0" }],
      consumes: {
        records: {
          ...records,
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
          activation: "on-demand",
        },
        suggestions: {
          ...suggestions,
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
      },
      contributions: ["slots", "slotContributions"],
      declarations: {
        provides: { slots: [nested] },
        consumes: { slots: [view] },
      },
    },
    { activate: async () => ({ slots: [nested], slotContributions: [view] }) },
  );
  const panelStarting = gate(),
    releasePanel = gate();
  const loadPanel = f.add(
    "example.panel",
    {
      contributions: ["slotContributions"],
      declarations: { consumes: { slots: [panel] } },
    },
    {
      activate: async () => {
        panelStarting.resolve();
        await releasePanel.promise;
        return { slotContributions: [panel] };
      },
    },
  );
  const loadBackground = f.add("example.background");
  const loadDemand = f.add("example.on-demand");
  const startup = new Set([
    "example.window",
    "example.front",
    "example.panel",
    "example.background",
    "example.records-provider",
    "example.suggestions-provider",
  ]);
  await f.runtime.reconcile(
    new Set([...startup, "example.base", "example.on-demand"]),
    undefined,
    startup,
    main.id,
  );
  expect(loadRoot).toHaveBeenCalledOnce();
  expect(loadFront).toHaveBeenCalledOnce();
  expect(base).toHaveBeenCalledOnce();
  expect(loadSuggestions).toHaveBeenCalledOnce();
  expect(loadRecords).not.toHaveBeenCalled();
  expect(loadPanel).not.toHaveBeenCalled();
  expect(loadBackground).not.toHaveBeenCalled();
  const mountPanel = (signal: AbortSignal) =>
    f.runtime.slotInstances.call(
      {
        key: "front",
        owner: "example.front",
        context: {
          sessionId: "",
          runId: "",
          signal,
        },
        request: { id: nested.id, sessionId: "", locale: "en" },
      },
      { operation: "mount", slot: nested.id, context: {} },
      async () => "",
    );
  const mounting = mountPanel(new AbortController().signal);
  await panelStarting.promise;
  const unmounted = new AbortController();
  const cancelled = mountPanel(unmounted.signal);
  unmounted.abort(new Error("Window closed"));
  await expect(cancelled).rejects.toThrow("Window closed");
  const simultaneous = mountPanel(new AbortController().signal);
  releasePanel.resolve();
  for (const mounted of await Promise.all([mounting, simultaneous]))
    expect(mounted).toMatchObject({
      snapshot: { contributions: [{ owner: "example.panel" }] },
    });
  const selected = await f.runtime.selectService("example.front", "records", {
    provider: "example.records-provider",
    service: "example.records-provider.read",
  });
  await selected.call("read", {});
  expect(getRecords).toHaveBeenCalledOnce();
  await Promise.all([f.runtime.finishStartup(), f.runtime.finishStartup()]);
  expect(loadPanel).toHaveBeenCalledOnce();
  expect(loadRecords).toHaveBeenCalledOnce();
  expect(loadBackground).toHaveBeenCalledOnce();
  expect(loadDemand).not.toHaveBeenCalled();
  await f.runtime.close();
});

function presentationFixture(verify = vi.fn(async () => {})) {
  const allowed = new Set([
    "example.window",
    "example.view",
    "example.provider",
  ]);
  const f = harness((id) => allowed.has(id));
  const kind = {
    id: "example.window.component",
    version: 1,
    mode: "ui" as const,
    contextSchema: { type: "object" },
    contentSchema: {
      type: "object",
      properties: { component: { type: "object" } },
      required: ["component"],
    },
  };
  const main = {
    id: "example.window.main",
    version: 1,
    kind: { id: kind.id, version: 1 },
  };
  const nested = { ...main, id: "example.view.panel" };
  const renderer = {
    ...main,
    id: "example.view.renderer",
    kind: { id: "yomni.ui.renderer", version: 1 },
  };
  const dataKind = { ...kind, id: "example.window.data", mode: "data" as const };
  const dataSlot = {
    ...main, id: "example.view.data", kind: { id: dataKind.id, version: 1 },
  };
  const command = {
    id: "example.view.open",
    title: "Open",
    requiredPermissions: [],
    readOnly: true,
    inputSchema: { type: "object" },
  };
  const component = {
    id: "example.view.widget",
    target: { slot: main.id, version: 1 },
    content: { component: { module: "widget", export: "default" } },
    commands: [command.id],
  };
  f.add(
    "example.window",
    {
      contributions: ["slots", "kinds"],
      declarations: { provides: { slots: [main], kinds: [kind, dataKind] } },
    },
    { activate: async () => ({ slots: [main], kinds: [kind, dataKind] }) },
  );
  const provider = f.add("example.provider"),
    entered = gate(),
    release = gate();
  const run = vi.fn(async () => "opened");
  const view = f.add(
    "example.view",
    {
      declarativeUi: true,
      hostRenderers: { widget: { root: "dist", entry: "widget.js" } },
      dependencies: [{ id: "example.provider", version: "1.0.0" }],
      contributions: ["slots", "slotContributions", "commands"],
      declarations: {
        provides: { slots: [nested, renderer, dataSlot], commands: [command] },
        consumes: { slots: [component] },
      },
    },
    {
      activate: async () => {
        entered.resolve();
        await release.promise;
        return {
          slots: [nested, renderer, dataSlot],
          slotContributions: [component],
          commands: [{ ...command, run }],
        };
      },
    },
    {
      verify,
      readFrontend: async () => ({
        body: new Uint8Array(),
        mime: "text/javascript",
      }),
    },
  );
  const call = (request: PluginSlotRequest) =>
    f.runtime.slotInstances.call(
      {
        key: "window",
        owner: "example.window",
        context: {
          sessionId: "",
          runId: "",
          signal: new AbortController().signal,
        },
        request: { id: main.id, sessionId: "", locale: "en" },
      },
      request,
      async () => "widget module",
    );
  const start = () =>
    f.runtime.reconcile(
      allowed,
      undefined,
      new Set(["example.window", "example.view"]),
      main.id,
    );
  const mount = async () =>
    (await call({ operation: "mount", slot: main.id, context: {} })) as {
      id: string;
      snapshot: PluginSlotSnapshot;
    };
  return {
    ...f,
    start,
    call,
    mount,
    allowed,
    main,
    nested,
    renderer,
    command,
    view,
    run,
    provider,
    entered,
    release,
  };
}

it("mounts and nests verified declarative UI before backend start, then keeps the same handle through the first command", async () => {
  const f = presentationFixture();
  await f.start();
  const mounted = await f.mount();
  const handle = mounted.snapshot.contributions[0]!.handle;
  const target = { mount: mounted.id, handle };
  expect(f.runtime.available("example.view")).toBe(false);
  expect(() =>
    f.runtime.slots.resolve("example.view", "example.view.data", {}, ""),
  ).toThrow("Slot unavailable");
  const lease = f.runtime.presentationSignal("example.view");
  await expect(f.call({ operation: "module", ...target })).resolves.toEqual({
    source: "widget module",
    export: "default",
  });
  const nested = await f.call({
    operation: "nested",
    ...target,
    request: { operation: "mount", slot: f.nested.id, context: {} },
  });
  expect(nested).toMatchObject({ snapshot: { mode: "ui" } });
  await expect(f.call({
    operation: "nested",
    ...target,
    request: { operation: "mount", slot: f.renderer.id, context: {} },
  })).resolves.toMatchObject({ snapshot: { mode: "data" } });
  expect(f.view).not.toHaveBeenCalled();
  expect(f.provider).not.toHaveBeenCalled();
  const firstClick = f.call({
    operation: "invoke",
    ...target,
    command: f.command.id,
    input: {},
  });
  await f.entered.promise;
  expect(f.run).not.toHaveBeenCalled();
  f.release.resolve();
  await expect(firstClick).resolves.toBe("opened");
  await f.runtime.finishStartup();
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.view).toHaveBeenCalledOnce();
  expect(f.provider).toHaveBeenCalledOnce();
  expect(lease.aborted).toBe(false);
  expect(f.runtime.slots.resolve("example.view", "example.view.data", {}, "").mode).toBe("data");
  expect(await f.call({ operation: "snapshot", mount: mounted.id })).toEqual(
    mounted.snapshot,
  );
  f.allowed.delete("example.view");
  expect(f.runtime.presentationAvailable("example.view")).toBe(false);
  await f.runtime.reconcile(f.allowed);
  expect(lease.aborted).toBe(true);
  await expect(f.call({ operation: "module", ...target })).rejects.toThrow();
  await f.runtime.close();
});

it("withdraws unstarted presentation when a required provider loses authorization", async () => {
  const f = presentationFixture();
  await f.start();
  const mount = await f.mount();
  const lease = f.runtime.presentationSignal("example.view");
  f.allowed.delete("example.provider");
  expect(f.runtime.presentationAvailable("example.view")).toBe(false);
  await f.runtime.reconcile(f.allowed);
  expect(lease.aborted).toBe(true);
  expect(f.view).not.toHaveBeenCalled();
  await expect(
    f.call({
      operation: "module",
      mount: mount.id,
      handle: mount.snapshot.contributions[0]!.handle,
    }),
  ).rejects.toThrow();
  await f.runtime.close();
});

it("keeps a failed presentation resource check closed during startup and on demand", async () => {
  const verify = vi.fn(async () => { throw new Error("Package revision changed"); });
  const f = presentationFixture(verify);
  await f.start();
  expect((await f.mount()).snapshot.contributions).toEqual([]);
  await f.runtime.finishStartup();
  expect(f.runtime.presentationAvailable("example.view")).toBe(false);
  expect(verify).toHaveBeenCalledOnce();
  await expect(f.runtime.demand("example.view")).rejects.toThrow("Package revision changed");
  expect(verify).toHaveBeenCalledTimes(2);
  expect(f.provider).not.toHaveBeenCalled();
  expect(f.view).not.toHaveBeenCalled();
  await f.runtime.close();
});

it("does not make a startup caller wait for unrelated work after its owner activates", async () => {
  const f = presentationFixture();
  const order: string[] = [];
  const other = "example.background";
  f.allowed.add(other);
  f.add(other, {}, {
    activate: async () => {
      order.push("background");
    },
  });
  await f.start();
  const first = f.runtime.demand("example.view");
  await f.entered.promise;
  const background = f.runtime.demand(other);
  const joined = f.runtime.demand("example.view").then(() => {
    expect(f.runtime.available("example.view")).toBe(true);
    order.push("ready");
  });
  f.release.resolve();
  await Promise.all([first, background, joined]);
  expect(order).toEqual(["ready", "background"]);
  expect(f.view).toHaveBeenCalledOnce();
  await f.runtime.close();
});

it("rejects startup waiters when a required provider is revoked mid-activation", async () => {
  const f = presentationFixture();
  await f.start();
  const first = f.runtime.demand("example.view");
  await f.entered.promise;
  const joined = f.runtime.demand("example.view");
  f.allowed.delete("example.provider");
  f.release.resolve();
  const results = await Promise.allSettled([first, joined]);
  expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
  expect(f.runtime.available("example.view")).toBe(false);
  expect(f.view).toHaveBeenCalledOnce();
  await f.runtime.close();
});

it("serializes concurrent demands so one selected revision loads and activates once", async () => {
  const f = harness();
  const entered = gate();
  const release = gate();
  const activate = vi.fn(async () => {});
  const load = vi.fn(async () => {
    entered.resolve();
    await release.promise;
    return { activate };
  });
  f.runtime.add({
    manifest: parsePluginManifest({
      id: "example.shared",
      name: "Shared",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: [],
      declarations: {},
    }),
    load,
  });
  await f.runtime.reconcile(new Set(["example.shared"]), undefined, empty());
  const first = f.runtime.demand("example.shared");
  const second = f.runtime.demand("example.shared");
  await entered.promise;
  expect(load).toHaveBeenCalledOnce();
  expect(activate).not.toHaveBeenCalled();
  release.resolve();
  await Promise.all([first, second]);
  expect(load).toHaveBeenCalledOnce();
  expect(activate).toHaveBeenCalledOnce();
  expect(f.storage).toHaveBeenCalledOnce();
  expect(f.runtime.available("example.shared")).toBe(true);
  await f.runtime.close();
});

it("rejects demands for missing dependencies and cycles before executing code while an unrelated root remains usable", async () => {
  const f = harness();
  const missing = f.add("example.missing-consumer", {
    dependencies: [{ id: "example.absent", version: "1.0.0" }],
  });
  const first = f.add("example.cycle-a", {
    provides: {
      "example.cycle-a.api": { contract: "example.a", apiVersion: 1 },
    },
    consumes: {
      other: { contract: "example.b", apiVersion: 1, autoBind: true },
    },
  });
  const second = f.add("example.cycle-b", {
    provides: {
      "example.cycle-b.api": { contract: "example.b", apiVersion: 1 },
    },
    consumes: {
      other: { contract: "example.a", apiVersion: 1, autoBind: true },
    },
  });
  const valid = f.add("example.valid");
  await f.runtime.reconcile(
    new Set([
      "example.missing-consumer",
      "example.cycle-a",
      "example.cycle-b",
      "example.valid",
    ]),
    undefined,
    empty(),
  );
  await expect(f.runtime.demand("example.missing-consumer")).rejects.toThrow();
  await expect(f.runtime.demand("example.cycle-a")).rejects.toThrow();
  expect(missing).not.toHaveBeenCalled();
  expect(first).not.toHaveBeenCalled();
  expect(second).not.toHaveBeenCalled();
  expect(f.storage).not.toHaveBeenCalled();
  await f.runtime.demand("example.valid");
  expect(valid).toHaveBeenCalledOnce();
  expect(f.runtime.available("example.valid")).toBe(true);
  expect(f.runtime.dependencyPlan().blocked).toEqual(
    new Set(["example.missing-consumer", "example.cycle-a", "example.cycle-b"]),
  );
  await f.runtime.close();
});

it("never enables an unselected installed plugin through a demand", async () => {
  const f = harness();
  const load = f.add("example.unselected");
  await f.runtime.reconcile(empty(), undefined, empty());
  await expect(f.runtime.demand("example.unselected")).rejects.toThrow();
  expect(load).not.toHaveBeenCalled();
  expect(f.storage).not.toHaveBeenCalled();
  expect(f.runtime.available("example.unselected")).toBe(false);
  await f.runtime.close();
});

it("rechecks enablement when a selected plugin is demanded after its grant was withdrawn", async () => {
  let enabled = true;
  const f = harness(() => enabled);
  const load = f.add("example.withdrawn");
  await f.runtime.reconcile(new Set(["example.withdrawn"]), undefined, empty());
  enabled = false;
  await expect(f.runtime.demand("example.withdrawn")).rejects.toThrow();
  expect(load).not.toHaveBeenCalled();
  expect(f.storage).not.toHaveBeenCalled();
  await f.runtime.close();
});

it("does not execute a required provider whose enablement was withdrawn after metadata resolution", async () => {
  let providerEnabled = true;
  const f = harness((id) => id !== "example.storage" || providerEnabled);
  const provider = f.add(
    "example.storage",
    {
      provides: { "example.storage.records": records },
    },
    {
      activate: async () => ({
        services: {
          "example.storage.records": {
            ...records,
            methods: { read: { call: async () => "current" } },
          },
        },
      }),
    },
  );
  const consumer = f.add("example.page", {
    consumes: { records: { ...records, autoBind: true } },
  });
  await f.runtime.reconcile(
    new Set(["example.storage", "example.page"]),
    undefined,
    empty(),
  );
  providerEnabled = false;
  try {
    await expect(f.runtime.demand("example.page")).rejects.toThrow();
    expect(provider).not.toHaveBeenCalled();
    expect(consumer).not.toHaveBeenCalled();
    expect(f.storage).not.toHaveBeenCalled();
  } finally {
    await f.runtime.close();
  }
});

it("orders deselection behind an in-flight demand and tears down the single activated generation", async () => {
  const f = harness();
  const entered = gate();
  const release = gate();
  let context!: PluginContext;
  const deactivate = vi.fn(async () => {});
  const load = f.add(
    "example.queued",
    {},
    {
      activate: async (activation) => {
        context = activation;
        entered.resolve();
        await release.promise;
      },
      deactivate,
    },
  );
  await f.runtime.reconcile(new Set(["example.queued"]), undefined, empty());
  const demand = f.runtime.demand("example.queued");
  await entered.promise;
  const deselect = f.runtime.reconcile(empty(), undefined, empty());
  expect(context.signal.aborted).toBe(false);
  release.resolve();
  await Promise.all([demand, deselect]);
  expect(load).toHaveBeenCalledOnce();
  expect(deactivate).toHaveBeenCalledOnce();
  expect(context.signal.aborted).toBe(true);
  expect(f.runtime.available("example.queued")).toBe(false);
  await expect(f.runtime.demand("example.queued")).rejects.toThrow();
  await f.runtime.close();
});

it("revokes old handles on deselection and refuses a new demand until the plugin is selected again", async () => {
  const f = harness();
  const handles: ServiceHandle[] = [];
  f.add(
    "example.storage",
    { provides: { "example.storage.records": records } },
    {
      activate: async () => ({
        services: {
          "example.storage.records": {
            ...records,
            methods: { read: { call: async () => "current" } },
          },
        },
      }),
    },
  );
  const consumer = f.add(
    "example.page",
    {
      consumes: { records: { ...records, autoBind: true } },
    },
    {
      activate: async (context) => {
        handles.push(context.services!.records!);
      },
    },
  );
  const selected = new Set(["example.storage", "example.page"]);
  await f.runtime.reconcile(selected, undefined, empty());
  await f.runtime.demand("example.page");
  await expect(handles[0]!.call("read", {})).resolves.toBe("current");
  await f.runtime.reconcile(empty(), undefined, empty());
  await expect(handles[0]!.call("read", {})).rejects.toThrow(
    /unavailable|disabled/i,
  );
  await expect(f.runtime.demand("example.page")).rejects.toThrow();
  expect(consumer).toHaveBeenCalledOnce();
  await f.runtime.reconcile(selected, undefined, empty());
  expect(consumer).toHaveBeenCalledOnce();
  await f.runtime.demand("example.page");
  expect(consumer).toHaveBeenCalledTimes(2);
  await expect(handles[1]!.call("read", {})).resolves.toBe("current");
  await expect(handles[0]!.call("read", {})).rejects.toThrow(
    /unavailable|disabled/i,
  );
  await f.runtime.close();
});
