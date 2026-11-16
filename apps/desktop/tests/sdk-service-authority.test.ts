import { expect, it } from "vitest";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import type { PluginContext } from "@yomni/contracts/plugin";
import { bindPluginModule } from "../../../packages/plugin-sdk/src/yomni-binding";
import { assertServiceCallPermissions } from "../../../packages/plugin-sdk/src/service-authority";

it("applies an actual caller's inherited policy before a service effect without changing its grant", async () => {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "fixture-storage",
  );
  let calls = 0,
    actor!: PluginContext;
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.effect",
      name: "Effect",
      apiVersion: 1,
      version: "1",
      main: "embedded",
      permissions: ["yomni.models.generate"],
      declarations: {},
      provides: {
        "example.effect.generate": {
          contract: "example.generate",
          apiVersion: 1,
        },
      },
    }),
    load: async () =>
      bindPluginModule({
        activate: async () => ({
          services: {
            "example.effect.generate": {
              contract: "example.generate",
              apiVersion: 1,
              methods: {
                generate: {
                  requiredPermissions: ["yomni.models.generate"],
                  call: async (_input, context) => {
                    assertServiceCallPermissions(context, [
                      "yomni.models.generate",
                    ]);
                    return ++calls;
                  },
                },
              },
            },
          },
        }),
      }),
  });
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.actor",
      name: "Actor",
      apiVersion: 1,
      version: "1",
      main: "embedded",
      permissions: ["yomni.models.generate"],
      declarations: {},
      consumes: {
        generate: {
          contract: "example.generate",
          apiVersion: 1,
          autoBind: true,
        },
      },
    }),
    load: async () =>
      bindPluginModule({
        activate: async (context) => {
          actor = context;
          return {};
        },
      }),
  });
  try {
    await runtime.reconcile(new Set(["example.effect", "example.actor"]), {});
    const handle = actor.services!.generate!;
    for (const policy of [{ readOnly: true }, { permissionBudget: [] }])
      await expect(
        actor.withCallPolicy!(policy, () => handle.call("generate", {})),
      ).rejects.toMatchObject({ code: "PERMISSION" });
    expect(calls).toBe(0);
    expect(actor.grantedPermissions.has("yomni.models.generate")).toBe(true);
    expect(await handle.call("generate", {})).toBe(1);
  } finally {
    await runtime.close();
  }
});
