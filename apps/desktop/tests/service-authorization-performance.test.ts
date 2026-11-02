import { describe, expect, it, vi } from "vitest";
import { performance } from "node:perf_hooks";
import type {
  PluginContext,
  PluginManifest,
  PluginService,
} from "@anypal/contracts";
import { PluginRuntime, parsePluginManifest } from "@anypal/plugin-host";

describe("service authorization work", () => {
  it("reuses operation authorization for repeated RPCs at a normal multi-service manifest scale", async () => {
    const host = new PluginRuntime(
      [],
      () => true,
      async () => "unused",
    );
    const permissions = Array.from(
      { length: 48 },
      (_, i) => `example.provider.permission${i}`,
    );
    const definitions = permissions.map((id) => ({
      id,
      title: id,
      description: id,
      scope: "global" as const,
    }));
    const services: Record<string, PluginService> = {};
    const provides: Record<
      string,
      import("@anypal/contracts").ServiceContract
    > = {};
    const consumes: Record<
      string,
      import("@anypal/contracts").PluginServiceRequirement
    > = {};
    for (let index = 0; index < 48; index++) {
      const contract = { contract: `example.service${index}`, apiVersion: 1 };
      const requiredPermissions = [permissions[index]!];
      provides[`example.provider.service${index}`] = contract;
      consumes[`service${index}`] = { ...contract, autoBind: true };
      services[`example.provider.service${index}`] = {
        ...contract,
        methods: Object.fromEntries(
          Array.from({ length: 12 }, (_, method) => [
            `method${method}`,
            { requiredPermissions, call: async () => "ready" },
          ]),
        ),
      };
    }
    let client!: PluginContext;
    host.add({
      manifest: parsePluginManifest({
        id: "example.provider",
        name: "Provider",
        version: "1",
        apiVersion: 1,
        main: "embedded",
        permissions,
        provides,
        declarations: { provides: { permissions: definitions } },
      }),
      load: async () => ({
        activate: async () => ({ permissions: definitions, services }),
      }),
    });
    host.add({
      manifest: parsePluginManifest({
        id: "example.consumer",
        name: "Consumer",
        version: "1",
        apiVersion: 1,
        main: "embedded",
        permissions,
        consumes,
        declarations: {},
      }),
      load: async () => ({
        activate: async (context) => {
          client = context;
        },
      }),
    });
    const internals = host as unknown as {
      captureAuthorization(
        id: string,
        permissions?: readonly string[],
      ): unknown;
      permissionHeld(id: string, permission: string): boolean;
      catalogChanged(): void;
    };
    let captures = 0,
      checks = 0,
      catalog = 0;
    const originalCapture = internals.captureAuthorization.bind(host);
    const originalCheck = internals.permissionHeld.bind(host);
    const originalCatalog = internals.catalogChanged.bind(host);
    internals.captureAuthorization = (...args) => {
      captures++;
      return originalCapture(...args);
    };
    internals.permissionHeld = (...args) => {
      checks++;
      return originalCheck(...args);
    };
    internals.catalogChanged = () => {
      catalog++;
      originalCatalog();
    };
    try {
      const started = performance.now();
      await host.reconcile(new Set(["example.provider", "example.consumer"]));
      const activationMs = performance.now() - started;
      await client.services!.service0!.call("method0", {});
      await host
        .serviceHandle("example.consumer", "service0")
        .call("method0", {});
      captures = 0;
      checks = 0;
      catalog = 0;
      const repeated = performance.now();
      for (let i = 0; i < 40; i++) {
        await client.services!.service0!.call("method0", {});
        await host
          .serviceHandle("example.consumer", "service0")
          .call("method0", {});
      }
      console.info("authorization scale", {
        aliases: 48,
        permissions: 48,
        methodsPerService: 12,
        calls: 80,
        activationMs: Math.round(activationMs),
        repeatedMs: Math.round(performance.now() - repeated),
        captures,
        permissionChecks: checks,
      });
      expect(catalog).toBe(0);
      expect(captures).toBe(0);
    } finally {
      internals.captureAuthorization = originalCapture;
      internals.permissionHeld = originalCheck;
      internals.catalogChanged = originalCatalog;
      await host.close();
    }
  });
});
