import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import {
  PluginRuntime,
  parsePluginPackage,
  type PluginSource,
} from "@yomni/plugin-host";
import {
  createExecutorSource,
  ExecutorCatalogClient,
  EXECUTOR_READ_PERMISSION,
} from "@yomni/plugin-sdk/executors";
import type {
  ConversationExecutorDefinition,
  PluginContext,
  PluginModule,
  ToolContext,
} from "@yomni/contracts";

const require = createRequire(import.meta.url),
  plugins = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
async function built(name: string): Promise<PluginSource> {
  const root = join(plugins, name);
  return {
    resourcePath: root,
    manifest: parsePluginPackage(
      JSON.parse(await readFile(join(root, "package.json"), "utf8")),
      JSON.parse(await readFile(join(root, "yomni-manifest.json"), "utf8")),
    ).manifest,
    load: async () => {
      const path = require.resolve(join(root, "dist/index.cjs"));
      delete require.cache[path];
      return require(path) as PluginModule;
    },
  };
}
function source(
  id: string,
  definition: ConversationExecutorDefinition,
  options: { duplicate?: boolean; settings?: boolean } = {},
) {
  let loads = 0;
  const listeners = new Set<() => void>();
  return {
    loads: () => loads,
    subscribers: () => listeners.size,
    changed: () => {
      for (const listener of listeners) listener();
    },
    source: {
      manifest: {
        id,
        name: id,
        version: "1",
        apiVersion: 1,
        main: "test",
        declarations: {},
        permissions: [EXECUTOR_READ_PERMISSION],
        optionalPermissions: [EXECUTOR_READ_PERMISSION],
        provides: {
          [id + ".source"]: {
            contract: "yomni.executors.source",
            apiVersion: 1,
          },
        },
      },
      load: async () => {
        loads++;
        return {
          activate: async (host) => ({
            services: {
              [id + ".source"]: createExecutorSource(host, {
                subscribe: (listener) => {
                  listeners.add(listener);
                  return () => {
                    listeners.delete(listener);
                  };
                },
                list: async () => ({
                  title: id,
                  settings: options.settings,
                  items: (options.duplicate
                    ? [definition, definition]
                    : [definition]
                  ).map(({ id, name, kind, icon, description }) => ({
                    id,
                    name,
                    kind,
                    ...(icon ? { icon } : {}),
                    ...(description ? { description } : {}),
                  })),
                }),
                resolve: async () => definition,
              }),
            },
          }),
        };
      },
    } satisfies PluginSource,
  };
}
async function fixture(sources: readonly PluginSource[]) {
  const root = await mkdtemp(join(tmpdir(), "yomni-executors-")),
    wanted = new Set([
      "yomni.executors",
      "test.consumer",
      ...sources.map((source) => source.manifest.id),
    ]);
  const runtime = new PluginRuntime(
    [],
    (id) => wanted.has(id),
    async (id) => join(root, id),
  );
  cleanup.push(async () => {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  });
  runtime.add(await built("executors"));
  for (const source of sources) runtime.add(source);
  let host!: PluginContext;
  runtime.add({
    manifest: {
      id: "test.consumer",
      name: "Catalog consumer",
      version: "1",
      apiVersion: 1,
      main: "test",
      declarations: {},
      permissions: [EXECUTOR_READ_PERMISSION],
      consumes: {
        catalog: {
          contract: "yomni.conversations.executors",
          apiVersion: 1,
          autoBind: true,
        },
      },
    },
    load: async () => ({
      activate: async (context) => {
        host = context;
      },
    }),
  });
  await runtime.reconcile(wanted, {}, new Set(["test.consumer"]));
  expect(
    runtime
      .list()
      .filter(
        (row) =>
          row.manifest.id === "test.consumer" ||
          row.manifest.id === "yomni.executors",
      )
      .map((row) => row.state),
  ).toEqual(["active", "active"]);
  const client = new ExecutorCatalogClient(host.services!.catalog!),
    context: ToolContext = { sessionId: "", runId: "", signal: host.signal };
  return { runtime, wanted, client, context };
}
const agent: ConversationExecutorDefinition = {
  id: "review",
  name: "Reviewer",
  kind: "agent",
  revision: "1",
  role: {
    id: "review",
    name: "Reviewer",
    prompt: "Review the work",
    tools: ["read_note"],
    selection: {
      profileId: "model-reference",
      model: "model-reference",
      reasoningEffort: "none",
    },
  },
};

it("loads the real default-agent source only when its public catalog is requested, without projects, models or runs", async () => {
  const h = await fixture([await built("default-agent")]);
  expect(
    h.runtime.list().find((row) => row.manifest.id === "yomni.default-agent")
      ?.state,
  ).toBe("inactive");
  const catalog = await h.client.list(h.context);
  expect(catalog.items).toEqual([
    {
      id: "default",
      name: "Yomni",
      description: "Start a conversation with the selected model",
      kind: "default",
      reference: { source: "yomni.default-agent.executors", id: "default" },
    },
  ]);
  expect(
    await h.client.resolve(catalog.items[0]!.reference, h.context),
  ).toMatchObject({
    owner: "yomni.default-agent",
    definition: { kind: "default", revision: "1" },
  });
});
it("aggregates ordinary clone sources, keeps model selections as references and derives management ownership from the source", async () => {
  const a = source("example.agents", agent, { settings: true }),
    h = await fixture([a.source]);
  expect(a.loads()).toBe(0);
  const catalog = await h.client.list(h.context);
  expect(a.loads()).toBe(1);
  expect(catalog.items[0]?.reference).toEqual({
    source: "example.agents.source",
    id: "review",
  });
  expect(catalog.managers).toEqual([
    {
      source: "example.agents.source",
      title: "example.agents",
      settingsId: "example.agents",
    },
  ]);
  expect(
    await h.client.resolve(catalog.items[0]!.reference, h.context),
  ).toEqual({ owner: "example.agents", definition: agent });
  await h.client.list(h.context);
  expect(a.loads()).toBe(1);
});
it("delivers source changes through the public catalog event and releases scoped subscriptions", async () => {
  const a = source("example.agents", agent);
  const h = await fixture([a.source]);
  await h.client.list(h.context);
  const events = h.client.changes(h.context);
  const next = events.next();
  await vi.waitFor(() => expect(a.subscribers()).toBe(1));
  a.changed();
  await expect(next).resolves.toMatchObject({ done: false, value: {} });
  await events.return?.();
  await vi.waitFor(() => expect(a.subscribers()).toBe(0));
});
it("subscribes before the first catalog read and settles after lazy source activation", async () => {
  const a = source("example.agents", agent);
  const h = await fixture([a.source]);
  const events = h.client.changes(h.context);
  const notifications: unknown[] = [];
  let closing = false;
  const reading = (async () => {
    try {
      for await (const value of events) notifications.push(value);
    } catch (error) {
      if (!closing) throw error;
    }
  })();
  await vi.waitFor(() => expect(a.subscribers()).toBe(1));
  expect((await h.client.list(h.context)).items).toHaveLength(1);
  const previous = notifications.length;
  await h.runtime.reconcile(h.wanted);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(notifications).toHaveLength(previous);
  a.changed();
  await vi.waitFor(() => expect(notifications).toHaveLength(previous + 1));
  closing = true;
  await events.return?.();
  await reading;
  expect(a.subscribers()).toBe(0);
});
it("keeps a healthy source usable when another catalog is invalid and rejects references after source disablement", async () => {
  const a = source("example.agents", agent),
    b = source("example.broken", agent, { duplicate: true }),
    h = await fixture([a.source, b.source]);
  const catalog = await h.client.list(h.context);
  expect(catalog.items).toHaveLength(1);
  expect(catalog.unavailable).toEqual(["example.broken"]);
  h.wanted.delete("example.agents");
  await h.runtime.reconcile(h.wanted);
  await expect(
    h.client.resolve(catalog.items[0]!.reference, h.context),
  ).rejects.toThrow(/Enable.*source|select another/);
});
it("validates a team's current member snapshot in its source rather than persisting a second catalog", async () => {
  const team = {
      ...agent,
      id: "team",
      kind: "team" as const,
      members: [agent.role!, agent.role!],
    },
    h = await fixture([source("example.teams", team).source]);
  const catalog = await h.client.list(h.context);
  expect(catalog.items[0]?.kind).toBe("team");
  await expect(
    h.client.resolve(catalog.items[0]!.reference, h.context),
  ).rejects.toThrow(/duplicate team members/);
});

it("passes reporting edges from ordinary team providers and rejects a fabricated reporting graph", async () => {
  const team: ConversationExecutorDefinition = {
    ...agent,
    id: "team",
    kind: "team",
    role: { ...agent.role!, id: "coordinator" },
    members: [agent.role!, { ...agent.role!, id: "lead" }],
    reportsTo: [{ memberId: "review", managerId: "lead" }],
  };
  const valid = source("example.team", team);
  const invalid = source("example.cycle", {
    ...team,
    reportsTo: [...team.reportsTo!, { memberId: "lead", managerId: "review" }],
  });
  const h = await fixture([valid.source, invalid.source]);
  await expect(
    h.client.resolve({ source: "example.team.source", id: team.id }, h.context),
  ).resolves.toEqual({ owner: "example.team", definition: team });
  await expect(
    h.client.resolve(
      { source: "example.cycle.source", id: team.id },
      h.context,
    ),
  ).rejects.toThrow(/reporting relationships/i);
});
