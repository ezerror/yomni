import { expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { transform } from "esbuild";
import {
  PluginRuntime,
  parsePluginManifest,
} from "../../../packages/plugin-host/src/index";
import { ServiceRegistry } from "../../../packages/plugin-host/src/service-registry";
import type { PluginContext, ProjectCatalogEvent } from "@yomni/contracts";
import { SlotRegistry } from "../../../packages/plugin-host/src/slots/slot-registry";

// Examples are shipped plugin resources, compiled and loaded as fixtures rather than host imports.
async function loadExample(name: string) {
  const source = await readFile(
    new URL(
      `../../../plugins/plugin-manager/skills/plugin-development/examples/${name}.ts`,
      import.meta.url,
    ),
    "utf8",
  );
  const { code } = await transform(source, {
    loader: "ts",
    format: "cjs",
    target: "node22",
  });
  const module = { exports: {} as Record<string, any> };
  new Function("require", "module", "exports", code)(
    createRequire(import.meta.url),
    module,
    module.exports,
  );
  return module.exports;
}

it("runs the shipped provider through normal declaration, permission and subscription lifecycles", async () => {
  const { activate } = await loadExample("counter-service");
  const declaration = JSON.parse(
    await readFile(
      new URL(
        "../../../plugins/plugin-manager/skills/plugin-development/examples/counter-manifest.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "storage",
  );
  let host!: PluginContext;
  runtime.add({
    manifest: parsePluginManifest({
      id: "local.counter",
      name: "Counter service",
      version: "0.1.0",
      apiVersion: 1,
      main: "embedded",
      ...declaration,
    }),
    load: async () => ({ activate }),
  });
  runtime.add({
    manifest: parsePluginManifest({
      id: "local.observer",
      name: "Observer",
      version: "0.1.0",
      apiVersion: 1,
      main: "embedded",
      permissions: ["local.counter.read", "local.counter.write"],
      declarations: {},
      consumes: {
        counter: {
          contract: "local.counter.data",
          apiVersion: 1,
          autoBind: true,
        },
      },
    }),
    load: async () => ({
      activate: async (context) => {
        host = context;
      },
    }),
  });
  try {
    await runtime.reconcile(new Set(["local.counter", "local.observer"]));
    expect(
      runtime
        .list()
        .map((entry) => [entry.manifest.id, entry.state, entry.error]),
    ).toEqual([
      ["local.counter", "active", undefined],
      ["local.observer", "active", undefined],
    ]);
    const handle = host.services!.counter!;
    const controller = new AbortController();
    const events = handle.subscribe("changed", {
      projectId: "a",
      signal: controller.signal,
    });
    const next = events.next();
    await expect(
      handle.call("increment", { amount: 2 }, { projectId: "a" }),
    ).resolves.toEqual({ value: 2, revision: 1 });
    expect((await next).value).toEqual({ value: 2, revision: 1 });
    await expect(
      handle.call("snapshot", {}, { projectId: "b" }),
    ).resolves.toEqual({ value: 0, revision: 0 });
    await expect(
      handle.call("increment", { amount: 999 }, { projectId: "a" }),
    ).rejects.toThrow(/amount/);
    controller.abort();
    await events.return?.();
  } finally {
    await runtime.close();
  }
});

it("keeps newer events when an initial snapshot arrives late, writes through the project owner, and unsubscribes", async () => {
  const { renameProject, watchProjects } = await loadExample("project-data");
  const permissions = new Set([
    "yomni.app-projects.read",
    "yomni.app-projects.write",
  ]);
  const registry = new ServiceRegistry(
    () => true,
    () => permissions,
  );
  const listeners = new Set<(event: unknown) => void>();
  const event = (revision: number): ProjectCatalogEvent => ({
    revision,
    snapshot: { activeId: "", items: [] },
  });
  let snapshot!: (value: ProjectCatalogEvent) => void;
  let written: unknown;
  registry.register("example.projects", {
    "example.projects.catalog": {
      contract: "yomni.projects.catalog",
      apiVersion: 1,
      methods: {
        snapshot: {
          requiredPermissions: ["yomni.app-projects.read"],
          call: async () =>
            new Promise((resolve) => {
              snapshot = resolve;
            }),
        },
      },
      events: {
        changed: {
          requiredPermissions: ["yomni.app-projects.read"],
          subscribe(emit) {
            listeners.add(emit);
            return () => {
              listeners.delete(emit);
            };
          },
        },
      },
    },
    "example.projects.operations": {
      contract: "yomni.projects.operations",
      apiVersion: 1,
      methods: {
        rename: {
          requiredPermissions: ["yomni.app-projects.write"],
          call: async (input, context) => {
            written = { input, projectId: context.projectId };
            return null;
          },
        },
      },
    },
  });
  const signal = new AbortController().signal;
  const services = registry.handles(
    "consumer",
    {
      projects: { contract: "yomni.projects.catalog", apiVersion: 1 },
      projectOperations: {
        contract: "yomni.projects.operations",
        apiVersion: 1,
      },
    },
    "p",
    {
      projects: {
        provider: "example.projects",
        service: "example.projects.catalog",
      },
      projectOperations: {
        provider: "example.projects",
        service: "example.projects.operations",
      },
    },
  );
  const host = { signal, services } as unknown as PluginContext;
  const revisions: number[] = [];
  const watching = watchProjects(
    host,
    { signal, projectId: "p" },
    (value: ProjectCatalogEvent) => revisions.push(value.revision),
  );
  await expect.poll(() => !!snapshot).toBe(true);
  for (const emit of listeners) emit(event(2));
  await expect.poll(() => revisions).toEqual([2]);
  snapshot(event(1));
  const observer = await watching;
  expect(revisions).toEqual([2]);
  await renameProject(host, "project-id", "New name", {
    projectId: "p",
    signal,
  });
  expect(written).toEqual({
    input: { id: "project-id", name: "New name" },
    projectId: "p",
  });
  await observer.stop();
  expect(listeners.size).toBe(0);
});

it("registers the example kind, concrete slot and foreign contribution without a business special case", async () => {
  const { kinds, slots, contribution } = await loadExample("data-slot");
  const registry = new SlotRegistry(() => true);
  const remove = registry.register("local.cards", kinds, slots, []);
  registry.register("local.greeting", [], [], [contribution]);
  expect(
    registry.resolve("local.cards", "local.cards.items", {}, "").matches[0]
      ?.contribution.content,
  ).toEqual({ title: "Hello" });
  const described = registry.describe();
  (described[0]!.definition as any).version = 999;
  expect(registry.describe()[0]!.definition.version).toBe(1);
  remove();
  expect(registry.describe()).toEqual([]);
});
