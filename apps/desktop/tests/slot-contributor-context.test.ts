import { afterEach, expect, it, vi } from "vitest";
import type {
  PluginContributions,
  PluginManifest,
  PluginSlotComponentApi,
  PluginSlotRequest,
  ServiceCallContext,
} from "@yomni/contracts";
import { PluginRuntime } from "../../../packages/plugin-host/src/runtime";
import { slotRequestSchema } from "../../../packages/plugin-host/src/slots/request-schema";
import { createSlotsApi } from "../../../packages/plugin-sdk/src/slots";
import { createFrontendServiceHandle } from "../../../packages/plugin-sdk/src/frontend-services";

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
  const calls: ServiceCallContext[] = [];
  const subscribers = new Map<string, (value: unknown) => void>();
  const manifests = new Map<string, PluginManifest>();
  const wanted = new Set([
    "example.layout",
    "example.data",
    "example.alpha",
    "example.beta",
  ]);
  const manifest = (id: string): PluginManifest => ({
    id,
    name: id,
    version: "1.0.0",
    apiVersion: 1,
    main: "index.js",
    permissions: [],
    declarations: {},
  });
  const layout: PluginContributions = {
    kinds: [
      {
        id: "example.layout.content",
        version: 1,
        extends: [{ id: "yomni.ui.floating-widget", version: 1 }],
      },
    ],
    slots: [
      {
        id: "example.layout.body",
        version: 1,
        kind: { id: "example.layout.content", version: 1 },
      },
    ],
  };
  runtime.add({
    manifest: {
      ...manifest("example.layout"),
      contributions: ["kinds", "slots"],
      declarations: {
        provides: { kinds: layout.kinds!, slots: layout.slots! },
      },
    },
    load: async () => ({
      activate: async () => layout,
    }),
  });
  runtime.add({
    manifest: {
      ...manifest("example.data"),
      provides: {
        "example.data.catalog": { contract: "example.catalog", apiVersion: 1 },
        "example.data.reference": {
          contract: "example.reference",
          apiVersion: 1,
          transport: "reference",
        },
      },
    },
    load: async () => ({
      activate: async () => ({
        services: {
          "example.data.catalog": {
            contract: "example.catalog",
            apiVersion: 1,
            methods: {
              read: {
                call: async (_input, context) => {
                  calls.push(context);
                  return {
                    caller: context.caller,
                    projectId: context.projectId,
                    sessionId: context.sessionId,
                  };
                },
              },
              sequence: {
                call: async () => null,
                stream: async function* (_input, context) {
                  yield context.caller;
                  yield context.sessionId;
                },
              },
            },
            events: {
              changed: {
                subscribe(emit, context) {
                  subscribers.set(context.caller, emit);
                  return () => {
                    subscribers.delete(context.caller);
                  };
                },
              },
            },
          },
          "example.data.reference": {
            contract: "example.reference",
            apiVersion: 1,
            transport: "reference",
            methods: { read: { call: async () => ({}) } },
          },
        },
      }),
    }),
  });
  for (const owner of ["example.alpha", "example.beta"]) {
    const contributions: PluginContributions = {
      slots: [
        {
          id: `${owner}.children`,
          version: 1,
          kind: { id: "example.layout.content", version: 1 },
        },
      ],
      slotContributions: [
        {
          id: `${owner}.body`,
          target: { slot: "example.layout.body", version: 1 },
          content: {
            component: { module: "body", export: "default" },
            props: {},
          },
        },
        {
          id: `${owner}.child`,
          target: { slot: `${owner}.children`, version: 1 },
          content: {
            component: { module: "child", export: "default" },
            props: {},
          },
        },
      ],
    };
    const metadata: PluginManifest = {
      ...manifest(owner),
      contributions: ["slots", "slotContributions"],
      declarations: {
        provides: { slots: contributions.slots! },
        consumes: { slots: contributions.slotContributions! },
      },
      consumes: {
        catalog: {
          contract: "example.catalog",
          apiVersion: 1,
          autoBind: true,
        },
        reference: {
          contract: "example.reference",
          apiVersion: 1,
          transport: "reference",
          autoBind: true,
        },
      },
    };
    manifests.set(owner, metadata);
    runtime.add({
      manifest: metadata,
      load: async () => ({
        async activate() {
          return contributions;
        },
      }),
    });
  }
  await runtime.reconcile(wanted);
  expect(runtime.list().filter((entry) => entry.state === "error")).toEqual([]);
  expect(
    runtime.list().map((entry) => [entry.manifest.id, entry.state]),
  ).toEqual([...wanted].map((id) => [id, "active"]));
  let instances = 0;
  const subscribe = runtime.slots.subscribe.bind(runtime.slots);
  vi.spyOn(runtime.slots, "subscribe").mockImplementation((listener) => {
    ++instances;
    const stop = subscribe(listener);
    return () => {
      --instances;
      stop();
    };
  });
  const page = new AbortController();
  const source = {
    key: "actual-window",
    owner: "example.layout",
    context: {
      projectId: "project-a",
      sessionId: "session-a",
      runId: "",
      signal: page.signal,
    },
    request: {
      id: "example.layout.body",
      sessionId: "session-a",
      locale: "en",
    },
  };
  const module = vi.fn(async () => "export default function Content() {}");
  const call = (request: PluginSlotRequest) =>
    runtime.slotInstances.call(
      source,
      slotRequestSchema.parse(structuredClone(request)),
      module,
      (owner, alias, scope, binding) => {
        const requirement = manifests.get(owner)?.consumes?.[alias];
        if (!requirement || requirement.transport === "reference")
          throw new Error("Frontend service must be a declared data service");
        return binding
          ? runtime.selectService(owner, alias, binding, scope)
          : runtime.serviceHandle(owner, alias, scope?.projectId);
      },
    );
  const loaded: PluginSlotComponentApi[] = [];
  const api = createSlotsApi(
    call,
    (listener) => runtime.slots.subscribe(listener),
    async (_source, _name, api) => {
      loaded.push(api);
      return "component";
    },
  );
  const mount = await api.mount({ slot: "example.layout.body", context: {} });
  expect((await mount.snapshot()).diagnostics).toEqual([]);
  return {
    runtime,
    wanted,
    page,
    manifests,
    subscribers,
    calls,
    module,
    loaded,
    instances: () => instances,
    call,
    mount,
  };
}

it("binds concurrent components and their nested slots to each actual contributor", async () => {
  const f = await fixture();
  const items = (await f.mount.snapshot()).contributions;
  const [alpha, beta] = items;
  expect(alpha?.owner).toBe("example.alpha");
  expect(beta?.owner).toBe("example.beta");
  const a = createFrontendServiceHandle(f.mount.services(alpha!), "catalog");
  const b = createFrontendServiceHandle(f.mount.services(beta!), "catalog");
  const eventsA = a.subscribe("changed"),
    eventsB = b.subscribe("changed");
  const results = await Promise.all([a.call("read", {}), b.call("read", {})]);
  expect(results).toEqual([
    { caller: "example.alpha", projectId: "project-a", sessionId: "session-a" },
    { caller: "example.beta", projectId: "project-a", sessionId: "session-a" },
  ]);
  f.subscribers.get("example.alpha")!({ owner: "a" });
  f.subscribers.get("example.beta")!({ owner: "b" });
  await expect(eventsA.next()).resolves.toMatchObject({
    value: { owner: "a" },
  });
  await expect(eventsB.next()).resolves.toMatchObject({
    value: { owner: "b" },
  });
  const stream = a.stream("sequence", {});
  await expect(stream.next()).resolves.toMatchObject({
    value: "example.alpha",
  });
  await expect(stream.next()).resolves.toMatchObject({ value: "session-a" });
  await stream.return?.();
  const child = await f.mount
    .slots(alpha!)
    .mount({ slot: "example.alpha.children", context: {} });
  const childItem = (await child.snapshot()).contributions[0]!;
  expect(childItem.owner).toBe("example.alpha");
  await expect(
    child.services(childItem).call("catalog", "read", {}),
  ).resolves.toMatchObject({ caller: "example.alpha" });
  await expect(
    f.mount.slots(alpha!).mount({ slot: "example.beta.children", context: {} }),
  ).rejects.toThrow();
  await expect(
    f.mount.services(alpha!).call("reference", "read", {}),
  ).rejects.toThrow("declared data service");
  await f.mount.loadComponent!(alpha!);
  expect(f.loaded[0]!.services).toBe(f.mount.services(alpha!));
  expect(f.loaded[0]!.slots).toBe(f.mount.slots(alpha!));
  await f.mount.dispose();
  expect(f.subscribers.size).toBe(0);
  expect(f.instances()).toBe(0);
  await expect(child.snapshot()).rejects.toThrow();
});

it("revokes old contributor channels and nested mounts across provider restart and page disposal", async () => {
  const f = await fixture();
  const alpha = (await f.mount.snapshot()).contributions[0]!;
  const transport = f.mount.services(alpha);
  const handle = createFrontendServiceHandle(transport, "catalog");
  const events = handle.subscribe("changed");
  await handle.call("read", {});
  const pending = events.next();
  const cancelled = expect(pending).rejects.toThrow();
  const child = await f.mount
    .slots(alpha)
    .mount({ slot: "example.alpha.children", context: {} });
  await f.runtime.reconcile(
    new Set([...f.wanted].filter((id) => id !== "example.alpha")),
  );
  await cancelled;
  expect(f.subscribers.size).toBe(0);
  await expect(child.snapshot()).rejects.toThrow();
  await f.runtime.reconcile(f.wanted);
  await expect(transport.call("catalog", "read", {})).rejects.toThrow();
  const replacement = (await f.mount.snapshot()).contributions.find(
    (item) => item.owner === "example.alpha",
  )!;
  expect(replacement.handle).not.toBe(alpha.handle);
  await expect(
    f.mount.services(replacement).call("catalog", "read", {}),
  ).resolves.toMatchObject({ caller: "example.alpha" });
  const newChild = await f.mount
    .slots(replacement)
    .mount({ slot: "example.alpha.children", context: {} });
  f.page.abort();
  expect(f.instances()).toBe(0);
  await expect(newChild.snapshot()).rejects.toThrow();
  await expect(
    f.mount.services(replacement).call("catalog", "read", {}),
  ).rejects.toThrow();
});
