import { describe, expect, it } from "vitest";
import {
  parsePluginManifest,
  parseCompositionDocument,
  resolveComposition,
  dumpComposition,
} from "@modera/plugin-host";
import { AgentPluginRuntime as PluginRuntime } from "@modera/agent-host";
import type { PluginSource } from "@modera/plugin-host";
import { ToolRegistry } from "@modera/agent-host";
import type { ServiceHandle, PluginManifest } from "@modera/contracts";

const contract = "example.text-transform";
const manifest = (id: string, extra: Partial<PluginManifest> = {}) =>
  parsePluginManifest({
    declarations: {},
    id,
    apiVersion: 1,
    version: "1.0.0",
    name: id,
    main: "dist/index.cjs",
    permissions: [],
    ...extra,
  });
const provider = (
  id: string,
  transform: (text: string) => string,
): PluginSource => ({
  manifest: manifest(id, {
    provides: { [id + ".text"]: { contract, apiVersion: 1 } },
  }),
  load: async () => ({
    activate: async () => ({
      services: {
        [id + ".text"]: {
          contract,
          apiVersion: 1,
          methods: {
            transform: { call: async (text) => transform(String(text)) },
          },
        },
      },
    }),
  }),
});
function fixture(optional = false, autoBind = false) {
  let handle: ServiceHandle | undefined;
  const tools = new ToolRegistry();
  const runtime = new PluginRuntime(
    tools,
    () => true,
    async () => "unused",
  );
  runtime.add(provider("example.upper", (text) => text.toUpperCase()));
  runtime.add(provider("example.bracket", (text) => `[${text}]`));
  runtime.add({
    manifest: manifest("example.consumer", {
      consumes: { text: { contract, apiVersion: 1, optional, autoBind } },
    }),
    load: async () => ({
      activate: async (context) => {
        handle = context.services?.text;
      },
    }),
  });
  return {
    runtime,
    tools,
    get handle() {
      return handle;
    },
  };
}
const wanted = new Set([
  "example.upper",
  "example.bracket",
  "example.consumer",
]);
const bind = (id: string) => ({
  "example.consumer": { text: { provider: id, service: id + ".text" } },
});

describe("contract bindings", () => {
  it("switches provider IDs by composition alone without changing consumer code", async () => {
    const f = fixture();
    for (const [id, expected] of [
      ["example.upper", "HELLO"],
      ["example.bracket", "[hello]"],
    ]) {
      const document = parseCompositionDocument({
        version: 1,
        profiles: { default: { services: bind(id!) } },
      });
      const resolved = resolveComposition({
        profile: "default",
        known: [...wanted],
        layers: [{ level: "global", path: "config.yml", document }],
      });
      await f.runtime.reconcile(wanted, resolved.serviceBindings);
      expect(f.runtime.list().every((p) => p.state === "active")).toBe(true);
      expect(await f.handle!.call("transform", "hello")).toBe(expected);
      expect(dumpComposition(resolved)).toHaveProperty("serviceBindings");
      await f.runtime.close();
    }
  });
  it("does not auto-select one or multiple installed providers", async () => {
    const f = fixture();
    await f.runtime.reconcile(wanted);
    expect(
      f.runtime.list().find((p) => p.manifest.id === "example.consumer")?.error,
    ).toMatch(/binding/);
    expect(f.handle).toBeUndefined();
    await f.runtime.close();
  });
  it("auto-binds an opted-in optional consumer only with one matching provider", async () => {
    const f = fixture(true, true);
    await f.runtime.reconcile(new Set(["example.consumer"]));
    expect(f.handle).toBeUndefined();
    await f.runtime.reconcile(new Set(["example.consumer", "example.upper"]));
    expect(await f.handle!.call("transform", "hello")).toBe("HELLO");
    await f.runtime.close();
    const ambiguous = fixture(true, true);
    await ambiguous.runtime.reconcile(wanted);
    expect(ambiguous.handle).toBeUndefined();
    await ambiguous.runtime.close();
  });
  it("pins active consumers; a changed binding waits for an explicit restart", async () => {
    const f = fixture();
    await f.runtime.reconcile(wanted, bind("example.upper"));
    const old = f.handle!;
    await f.runtime.reconcile(wanted, bind("example.bracket"));
    expect(await old.call("transform", "x")).toBe("X");
    expect(
      f.runtime.list().find((p) => p.manifest.id === "example.consumer")?.error,
    ).toMatch(/restart/);
    await f.runtime.close();
    await f.runtime.reconcile(wanted, bind("example.bracket"));
    expect(await f.handle!.call("transform", "x")).toBe("[x]");
    await expect(old.call("transform", "x")).rejects.toThrow();
    await f.runtime.close();
  });
  it("does not activate an optional bound provider that is disabled", async () => {
    const f = fixture(true);
    await f.runtime.reconcile(
      new Set(["example.consumer"]),
      bind("example.upper"),
    );
    expect(f.handle).toBeUndefined();
    expect(
      f.runtime.list().find((p) => p.manifest.id === "example.upper")?.state,
    ).toBe("inactive");
    await f.runtime.close();
  });
  it("disables required consumers when their provider is removed", async () => {
    const f = fixture();
    await f.runtime.reconcile(wanted, bind("example.upper"));
    const old = f.handle!;
    await f.runtime.reconcile(new Set(["example.consumer"]));
    expect(f.runtime.available("example.consumer")).toBe(false);
    await expect(old.call("transform", "x")).rejects.toThrow();
    await f.runtime.close();
  });
  it("ignores project bindings and reports the machine-wide restriction", () => {
    const resolved = resolveComposition({
      profile: "default",
      known: [...wanted],
      layers: [
        {
          level: "global",
          path: "global.yml",
          document: parseCompositionDocument({
            version: 1,
            profiles: { default: { services: bind("example.upper") } },
          }),
        },
        {
          level: "project",
          path: "project.yml",
          document: parseCompositionDocument({
            version: 1,
            profiles: { default: { services: bind("example.bracket") } },
          }),
        },
      ],
    });
    expect(resolved.serviceBindings).toEqual(bind("example.upper"));
    expect(resolved.warnings[0]?.message).toMatch(/machine-wide/);
    expect(() =>
      parseCompositionDocument({
        version: 1,
        profiles: {
          default: {
            services: { x: { y: [{ provider: "a", service: "a.x" }] } },
          },
        },
      }),
    ).toThrow();
  });
  it("rolls back services if a later contribution fails activation", async () => {
    const runtime = new PluginRuntime(
      new ToolRegistry(),
      () => true,
      async () => "unused",
    );
    runtime.add({
      manifest: manifest("bad", {
        provides: { "bad.text": { contract, apiVersion: 1 } },
      }),
      load: async () => ({
        activate: async () => ({
          services: {
            "bad.text": {
              contract,
              apiVersion: 1,
              methods: { run: { call: async () => "x" } },
            },
          },
          translations: [
            { namespace: "not.owned", resources: { en: { x: "x" } } },
          ],
        }),
      }),
    });
    await runtime.reconcile(new Set(["bad"]));
    expect(runtime.list()[0]?.state).toBe("error");
    expect(runtime.services.resolve("bad.text")).toBeUndefined();
    await runtime.close();
  });
  it("injects project-only services but checks both owners in the caller's project", async () => {
    let handle: ServiceHandle | undefined;
    const enabled = new Set(["one"]);
    const runtime = new PluginRuntime(
      new ToolRegistry(),
      (_id, project) => !!project && enabled.has(project),
      async () => "unused",
    );
    runtime.add(provider("example.upper", (text) => text.toUpperCase()));
    runtime.add({
      manifest: manifest("example.consumer", {
        consumes: { text: { contract, apiVersion: 1 } },
      }),
      load: async () => ({
        activate: async (context) => {
          handle = context.services?.text;
        },
      }),
    });
    await runtime.reconcile(
      new Set(["example.upper", "example.consumer"]),
      bind("example.upper"),
    );
    expect(await handle!.call("transform", "a", { projectId: "one" })).toBe(
      "A",
    );
    await expect(
      handle!.call("transform", "a", { projectId: "two" }),
    ).rejects.toThrow();
    await expect(handle!.call("transform", "a")).rejects.toThrow();
    enabled.clear();
    await expect(
      handle!.call("transform", "a", { projectId: "one" }),
    ).rejects.toThrow();
    await runtime.close();
  });
  it("stops consumers on provider removal and re-injects on a new activation", async () => {
    const f = fixture();
    await f.runtime.reconcile(wanted, bind("example.upper"));
    const old = f.handle!;
    await f.runtime.remove("example.upper");
    expect(
      f.runtime.list().find((p) => p.manifest.id === "example.consumer")?.state,
    ).toBe("inactive");
    f.runtime.add(provider("example.upper", (text) => "new:" + text));
    await f.runtime.reconcile(wanted);
    expect(await f.handle!.call("transform", "x")).toBe("new:x");
    await expect(old.call("transform", "x")).rejects.toThrow();
    await f.runtime.close();
  });
  it("rejects advertised service mismatch and undeclared event permissions", async () => {
    for (const service of [
      {
        contract: "wrong",
        apiVersion: 1,
        methods: { run: { call: async () => null } },
      },
      {
        contract,
        apiVersion: 1,
        methods: { run: { call: async () => null } },
        events: {
          changed: {
            requiredPermissions: ["pal.network.fetch" as const],
            subscribe: () => () => {},
          },
        },
      },
    ]) {
      const runtime = new PluginRuntime(
        new ToolRegistry(),
        () => true,
        async () => "unused",
      );
      runtime.add({
        manifest: manifest("provider", {
          provides: { "provider.text": { contract, apiVersion: 1 } },
        }),
        load: async () => ({
          activate: async () => ({ services: { "provider.text": service } }),
        }),
      });
      await runtime.reconcile(new Set(["provider"]));
      expect(runtime.list()[0]?.state).toBe("error");
      expect(runtime.services.resolve("provider.text")).toBeUndefined();
      await runtime.close();
    }
  });
});
