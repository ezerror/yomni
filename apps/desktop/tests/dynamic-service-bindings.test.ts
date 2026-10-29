import { expect, it, vi } from "vitest";
import { PluginRuntime, parsePluginManifest } from "@anypal/plugin-host";
import type { PluginContext, ServiceContract } from "@anypal/contracts";

const contract: ServiceContract = {
  contract: "example.dynamic-text",
  apiVersion: 1,
};

it("refreshes public dynamic aliases without restarting their consumer and revokes old provider handles", async () => {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "unused",
  );
  const activations: PluginContext[] = [];
  const deactivate = vi.fn(async () => {});
  let generation = 0;
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.dynamic-provider",
      apiVersion: 1,
      version: "1.0.0",
      name: "Provider",
      main: "embedded",
      permissions: [],
      declarations: {},
      provides: { "example.dynamic-provider.text": contract },
    }),
    load: async () => ({
      activate: async () => {
        const current = ++generation;
        return {
          services: {
            "example.dynamic-provider.text": {
              ...contract,
              methods: { read: { call: async () => current } },
            },
          },
        };
      },
    }),
  });
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.dynamic-consumer",
      apiVersion: 1,
      version: "1.0.0",
      name: "Consumer",
      main: "embedded",
      permissions: [],
      declarations: {},
      consumes: {
        text: {
          ...contract,
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
      },
    }),
    load: async () => ({
      activate: async (context) => {
        activations.push(context);
      },
      deactivate,
    }),
  });
  const wanted = new Set(["example.dynamic-consumer"]);
  const current = () => activations.at(-1)!;
  try {
    await runtime.reconcile(wanted);
    expect(current().services).toBeDefined();
    expect(current().services?.text).toBeUndefined();
    wanted.add("example.dynamic-provider");
    await runtime.reconcile(wanted);
    const first = current().services!.text!;
    expect(await first.call("read", {})).toBe(1);
    expect(activations).toHaveLength(1);
    expect(deactivate).not.toHaveBeenCalled();
    wanted.delete("example.dynamic-provider");
    await runtime.reconcile(wanted);
    expect(current().services?.text).toBeUndefined();
    await expect(first.call("read", {})).rejects.toThrow();
    expect(activations).toHaveLength(1);
    expect(deactivate).not.toHaveBeenCalled();
    wanted.add("example.dynamic-provider");
    await runtime.reconcile(wanted);
    expect(await current().services!.text!.call("read", {})).toBe(2);
    await expect(first.call("read", {})).rejects.toThrow();
    const oldContext = current();
    wanted.delete("example.dynamic-consumer");
    await runtime.reconcile(wanted);
    expect(oldContext.services?.text).toBeUndefined();
    wanted.add("example.dynamic-consumer");
    await runtime.reconcile(wanted);
    expect(activations).toHaveLength(2);
    expect(oldContext.services?.text).toBeUndefined();
    expect(await current().services!.text!.call("read", {})).toBe(2);
  } finally {
    await runtime.close();
  }
});

it("admits dynamic aliases only when optional automatic discovery is explicit", () => {
  const manifest = {
    id: "example.dynamic-consumer",
    apiVersion: 1,
    version: "1.0.0",
    name: "Consumer",
    main: "embedded",
    permissions: [],
    declarations: {},
  };
  for (const requirement of [
    { ...contract, bindingMode: "dynamic" },
    { ...contract, bindingMode: "dynamic", optional: true },
    { ...contract, bindingMode: "dynamic", autoBind: true },
  ])
    expect(() =>
      parsePluginManifest({ ...manifest, consumes: { text: requirement } }),
    ).toThrow();
  expect(() =>
    parsePluginManifest({
      ...manifest,
      consumes: {
        text: {
          ...contract,
          bindingMode: "dynamic",
          optional: true,
          autoBind: true,
        },
      },
    }),
  ).not.toThrow();
});

it("allocates project lifetimes during activation and revokes them when initialization fails or the plugin is disabled", async () => {
  const runtime = new PluginRuntime(
    [],
    (_id, projectId) => projectId !== "disabled",
    async () => "unused",
  );
  const scopes: AbortSignal[] = [];
  const permission = {
    id: "example.initializer.initialize",
    title: "Initialize",
    description: "Initialize project resources",
    scope: "project" as const,
  };
  let fail = true;
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.initializer",
      apiVersion: 1,
      version: "1.0.0",
      name: "Initializer",
      main: "embedded",
      permissions: [permission.id],
      contributions: ["permissions"],
      declarations: { provides: { permissions: [permission] } },
    }),
    load: async () => ({
      activate: async (context) => {
        // Project listeners/transport restoration need their cancellation scope
        // while activate is awaiting initialization, including self-owned permissions.
        const scope = context.scopeSignal!("project");
        scopes.push(scope);
        expect(scope.aborted).toBe(false);
        expect(() => context.scopeSignal!("disabled")).toThrow(
          "PLUGIN_DISABLED",
        );
        if (fail) throw new Error("Initialization failed");
        return { permissions: [permission] };
      },
    }),
  });
  const wanted = new Set(["example.initializer"]);
  try {
    await runtime.reconcile(wanted);
    expect(runtime.list()[0]?.state).toBe("error");
    expect(runtime.list()[0]?.error).toContain("Initialization failed");
    expect(scopes[0]?.aborted).toBe(true);
    expect(() => runtime.scopeSignal("example.initializer", "project")).toThrow(
      "PLUGIN_DISABLED",
    );
    fail = false;
    await runtime.reconcile(wanted);
    expect(runtime.list()[0]?.state, JSON.stringify(runtime.list())).toBe(
      "active",
    );
    expect(scopes).toHaveLength(2);
    expect(scopes[1]?.aborted).toBe(false);
    expect(runtime.scopeSignal("example.initializer", "project")).toBe(
      scopes[1],
    );
    expect(scopes[0]?.aborted).toBe(true);
    await runtime.reconcile(new Set());
    expect(scopes[1]?.aborted).toBe(true);
    expect(() => runtime.scopeSignal("example.initializer", "project")).toThrow(
      "PLUGIN_DISABLED",
    );
  } finally {
    await runtime.close();
  }
});
