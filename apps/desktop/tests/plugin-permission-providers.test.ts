import { describe, expect, it } from "vitest";
import { parsePluginManifest, PluginRuntime } from "@anypal/plugin-host";
import type { PluginManifest, ServiceHandle } from "@anypal/contracts";

const permission = "example.data.read";
const definition = {
  id: permission,
  title: "Read data",
  description: "Read provider data",
  scope: "project" as const,
};
const manifest = (id: string, extra: Partial<PluginManifest>) =>
  parsePluginManifest({
    id,
    name: id,
    apiVersion: 1,
    version: "1.0.0",
    main: "embedded",
    permissions: [permission],
    declarations: {},
    ...extra,
  });

describe("plugin-defined permission providers", () => {
  it("resolves a different plugin's declaration and revokes consumers and channels with its lifetime", async () => {
    const runtime = new PluginRuntime(
      [],
      () => true,
      async () => "unused",
    );
    let handle: ServiceHandle | undefined;
    let subscriptions = 0;
    let duringActivation: unknown;
    let activationStream: AsyncIterableIterator<unknown> | undefined;
    runtime.add({
      manifest: manifest("example.data", {
        declarations: { provides: { permissions: [definition] } },
        provides: {
          "example.data.service": {
            contract: "example.records",
            apiVersion: 1,
          },
        },
      }),
      async load() {
        return {
          async activate() {
            return {
              permissions: [definition],
              services: {
                "example.data.service": {
                  contract: "example.records",
                  apiVersion: 1,
                  methods: {
                    read: {
                      requiredPermissions: [permission],
                      async call() {
                        return 7;
                      },
                    },
                  },
                  events: {
                    changed: {
                      requiredPermissions: [permission],
                      subscribe() {
                        ++subscriptions;
                        return () => {
                          --subscriptions;
                        };
                      },
                    },
                  },
                },
              },
            };
          },
        };
      },
    });
    runtime.add({
      manifest: manifest("example.consumer", {
        consumes: {
          data: { contract: "example.records", apiVersion: 1, autoBind: true },
        },
      }),
      async load() {
        return {
          async activate(context) {
            handle = context.services?.data;
            duringActivation = await handle!.call(
              "read",
              {},
              { projectId: "project" },
            );
            activationStream = handle!.subscribe("changed", {
              projectId: "project",
            });
          },
        };
      },
    });
    const wanted = new Set(["example.consumer", "example.data"]);
    try {
      await runtime.reconcile(wanted);
      expect(
        runtime.available("example.consumer", "project"),
        JSON.stringify(runtime.list()),
      ).toBe(true);
      expect(duringActivation).toBe(7);
      expect(subscriptions).toBe(1);
      await activationStream!.return!();
      expect(await handle!.call("read", {}, { projectId: "project" })).toBe(7);
      const previous = handle!;
      const stream = previous.subscribe("changed", { projectId: "project" });
      const pending = stream.next().then(
        () => "resolved",
        () => "revoked",
      );
      expect(subscriptions).toBe(1);
      await runtime.reconcile(new Set(["example.consumer"]));
      expect(await pending).toBe("revoked");
      expect(subscriptions).toBe(0);
      expect(runtime.permissions.get(permission)).toBeUndefined();
      expect(runtime.available("example.consumer", "project")).toBe(false);
      await expect(
        previous.call("read", {}, { projectId: "project" }),
      ).rejects.toThrow();
      await runtime.reconcile(wanted);
      expect(await handle!.call("read", {}, { projectId: "project" })).toBe(7);
      await expect(
        previous.call("read", {}, { projectId: "project" }),
      ).rejects.toThrow();
    } finally {
      await runtime.close();
    }
  });

  it("accepts a consumer manifest but refuses activation without a declared permission provider", async () => {
    const runtime = new PluginRuntime(
      [],
      () => true,
      async () => "unused",
    );
    let activated = false;
    runtime.add({
      manifest: manifest("example.consumer", {}),
      async load() {
        return {
          async activate() {
            activated = true;
          },
        };
      },
    });
    try {
      await runtime.reconcile(new Set(["example.consumer"]));
      expect(activated).toBe(false);
      expect(runtime.list()[0]?.error).toContain(
        "Permission requires one declared provider",
      );
    } finally {
      await runtime.close();
    }
  });
});
