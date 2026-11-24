import { describe, expect, it, vi } from "vitest";
import {
  UI_DESCRIPTOR_KIND,
  type PluginUiContribution,
  type ServiceHandle,
} from "@yomni/contracts";
import { SlotRegistry } from "../../../packages/plugin-host/src/slots/slot-registry";
import { UiRegistry } from "../../../packages/plugin-host/src/ui-registry";
import {
  PluginRuntime,
  type PluginSource,
} from "../../../packages/plugin-host/src/runtime";
import { parsePluginManifest } from "../../../packages/plugin-host/src/manifest";
import { PluginCatalogClient } from "../../../packages/plugin-sdk/src/plugin-catalog";

const portable = (id: string): PluginUiContribution => ({
  id,
  slot: "yomni.sidebar.footer.action",
  requiredPermissions: [],
  render: async () => ({ title: id, children: [{ type: "text", text: id }] }),
});

describe("UI position directory", () => {
  it("keeps explicitly declared IDs compatible with a native UI of the same ID", () => {
    const slots = new SlotRegistry(() => true);
    slots.register(
      "fixture",
      [],
      [],
      [
        {
          id: "fixture.footer",
          target: { kind: "yomni.ui.floating-widget", version: 1 },
          content: {
            component: { module: "widget", export: "default" },
            props: {},
          },
        },
      ],
    );
    const registry = new UiRegistry(
      () => true,
      undefined,
      undefined,
      undefined,
      slots,
    );
    registry.register(
      "fixture",
      portable("fixture.footer"),
      new AbortController().signal,
    );
    expect(registry.list("p").map((item) => item.id)).toEqual([
      "fixture.footer",
    ]);
    expect(
      slots.catalog({ id: "yomni.ui.floating-widget", version: 1 }, "p")
        .contributions,
    ).toHaveLength(1);
  });
  it("normalizes portable and iframe declarations once while retaining native execution and descriptor defaults", async () => {
    const slots = new SlotRegistry(() => true);
    const registry = new UiRegistry(
      () => true,
      undefined,
      undefined,
      undefined,
      slots,
    );
    const lifetime = new AbortController();
    registry.register("fixture", portable("fixture.footer"), lifetime.signal);
    registry.register(
      "fixture",
      {
        ...portable("fixture.panel"),
        slot: "yomni.ui.panel",
        frontend: "page",
        launcher: { title: "Panel", defaultRegion: "right" },
        restoreVersion: 1,
      },
      lifetime.signal,
    );
    slots.register(
      "layout",
      [],
      [
        {
          id: "layout.panels",
          version: 1,
          kind: { id: "yomni.ui.panel", version: 1 },
        },
      ],
      [],
    );
    const mounted = slots.resolve("layout", "layout.panels", {}, "p");
    expect(mounted.mode).toBe("data");
    expect(mounted.matches.map((item) => item.contribution.id)).toEqual([
      "fixture.panel",
    ]);
    const catalog = slots.catalog(UI_DESCRIPTOR_KIND, "p");
    expect(catalog.contributions).toHaveLength(2);
    expect(
      catalog.contributions.find((item) => item.id === "fixture.panel")?.content
        .descriptor,
    ).toMatchObject({
      id: "fixture.panel",
      owner: "fixture",
      frontend: "page",
      scope: "conversation",
      restoreVersion: 1,
      launcher: { title: "Panel", defaultRegion: "right" },
    });
    expect(registry.list("p")).toEqual(
      catalog.contributions.map((item) => item.content.descriptor),
    );
    await expect(
      registry.request(
        { id: "fixture.footer", sessionId: "s", locale: "en" },
        {
          projectId: "p",
          sessionId: "s",
          runId: "ui",
          signal: lifetime.signal,
        },
      ),
    ).resolves.toMatchObject({
      children: [{ type: "text", text: "fixture.footer" }],
    });
    (catalog.contributions[0]!.content.descriptor as { id: string }).id =
      "changed";
    expect(registry.list("p")[0]!.id).toBe("fixture.footer");
  });

  it("uses the same project availability for directory and owned slots without granting commands", () => {
    const enabled = new Set(["fixture", "layout"]);
    const available = (owner: string, project = "") =>
      enabled.has(owner) && (owner !== "fixture" || project === "a");
    const slots = new SlotRegistry(available);
    const registry = new UiRegistry(
      available,
      undefined,
      undefined,
      undefined,
      slots,
    );
    const remove = registry.register(
      "fixture",
      portable("fixture.footer"),
      new AbortController().signal,
    );
    slots.register(
      "layout",
      [],
      [
        {
          id: "layout.footer",
          version: 1,
          kind: { id: "yomni.sidebar.footer.action", version: 1 },
        },
      ],
      [],
    );
    expect(slots.catalog(UI_DESCRIPTOR_KIND, "b").contributions).toEqual([]);
    expect(slots.resolve("layout", "layout.footer", {}, "b").matches).toEqual(
      [],
    );
    const match = slots.resolve("layout", "layout.footer", {}, "a").matches[0]!;
    expect(match.contribution.commands).toEqual([]);
    expect(registry.list("a").map((item) => item.id)).toEqual([
      "fixture.footer",
    ]);
    enabled.delete("fixture");
    expect(registry.list("a")).toEqual([]);
    enabled.add("fixture");
    remove();
    expect(slots.catalog(UI_DESCRIPTOR_KIND, "a").contributions).toEqual([]);
  });

  it("removes and refreshes same-ID activations without changing an unrelated entry's generation", async () => {
    const source = (owner: string, version: string): PluginSource => {
      const entry = portable(`${owner}.footer`);
      return {
        manifest: parsePluginManifest({
          id: owner,
          name: owner,
          version,
          apiVersion: 1,
          main: "embedded",
          permissions: [],
          declarations: {
            provides: { ui: [{ id: entry.id, slot: entry.slot }] },
          },
        }),
        load: async () => ({ activate: async () => ({ ui: [entry] }) }),
      };
    };
    const runtime = new PluginRuntime(
      [],
      () => true,
      async (owner) => `/unused/${owner}`,
    );
    runtime.add(source("example.first", "1.0.0"));
    runtime.add(source("example.second", "1.0.0"));
    const enabled = new Set(["example.first", "example.second"]);
    try {
      await runtime.reconcile(enabled);
      expect(runtime.list().map((item) => item.state)).toEqual([
        "active",
        "active",
      ]);
      const before = runtime.slots.catalog(UI_DESCRIPTOR_KIND, "p");
      const second = before.contributions.find(
        (item) => item.owner === "example.second",
      )!;
      await runtime.remove("example.first");
      expect(runtime.ui.list("p").map((item) => item.owner)).toEqual([
        "example.second",
      ]);
      runtime.add(source("example.first", "2.0.0"));
      await runtime.reconcile(enabled);
      const after = runtime.slots.catalog(UI_DESCRIPTOR_KIND, "p");
      expect(
        after.contributions.find((item) => item.owner === "example.second")
          ?.generation,
      ).toBe(second.generation);
      expect(
        after.contributions.find((item) => item.owner === "example.first")
          ?.generation,
      ).not.toBe(
        before.contributions.find((item) => item.owner === "example.first")
          ?.generation,
      );
      await runtime.reconcile(new Set(["example.second"]));
      expect(runtime.ui.list("p").map((item) => item.owner)).toEqual([
        "example.second",
      ]);
    } finally {
      await runtime.close();
    }
  });

  it("binds named renderers when their actual owner arrives and revokes them across disable, version change and restore", async () => {
    const runtime = new PluginRuntime(
      [],
      () => true,
      async () => "unused",
    );
    const provider = "example.provider";
    const layout = "example.layout";
    const slotId = layout + ".nested";
    const id = provider + ".action";
    const binding = {
      id,
      target: { slot: slotId, version: 2 },
      content: { renderer: id },
    };
    const render = vi.fn(async () => ({ title: "Ready", children: [] }));
    const cleanup = vi.fn();
    const source = (
      name: string,
      declarations: NonNullable<
        import("@yomni/contracts").PluginManifest["declarations"]
      >,
      activate: () => import("@yomni/contracts").PluginContributions,
    ): PluginSource => ({
      manifest: parsePluginManifest({
        id: name,
        name,
        version: "1.0.0",
        apiVersion: 1,
        main: "embedded",
        permissions: [],
        declarations,
      }),
      load: async () => ({ activate: async () => activate() }),
    });
    const addLayout = (version: number) => {
      const slots = [
        { id: slotId, version, kind: { id: "yomni.ui.renderer", version: 1 } },
      ];
      runtime.add(source(layout, { provides: { slots } }, () => ({ slots })));
    };
    const enabled = new Set([provider, layout]);
    try {
      runtime.add(
        source(provider, { consumes: { slots: [binding] } }, () => ({
          renderers: [
            { id, requiredPermissions: [], render, unmount: cleanup },
          ],
        })),
      );
      await runtime.reconcile(enabled);
      expect(runtime.available(provider)).toBe(true);
      expect(runtime.ui.list("p")).toEqual([]);
      addLayout(1);
      await runtime.reconcile(enabled);
      expect(runtime.ui.list("p")).toEqual([]);
      await runtime.remove(layout);
      addLayout(2);
      await runtime.reconcile(enabled);
      const snapshot = runtime.slots.catalogSlot(slotId, 2, "p");
      expect(snapshot.contributions).toHaveLength(1);
      expect(snapshot.contributions[0]?.content.descriptor).toMatchObject({
        id,
        slotId,
        slot: "yomni.ui.inline",
      });
      expect(
        runtime.slots.catalog(
          { id: "yomni.conversation.welcome.body", version: 1 },
          "p",
        ).contributions,
      ).toEqual([]);
      expect(render).not.toHaveBeenCalled();
      const caller = {
        key: "ui",
        owner: layout,
        context: {
          sessionId: "s",
          projectId: "p",
          runId: "",
          signal: new AbortController().signal,
        },
        request: { id: slotId, sessionId: "s", locale: "en" },
      };
      const call = (request: import("@yomni/contracts").PluginSlotRequest) =>
        runtime.slotInstances.call(caller, request, async () => "");
      const mount = (await call({
        operation: "mount",
        slot: slotId,
        context: { projectId: "p" },
      })) as {
        id: string;
        snapshot: import("@yomni/contracts").PluginSlotSnapshot;
      };
      const handle = mount.snapshot.contributions[0]!.handle;
      await expect(
        call({ operation: "renderView", mount: mount.id, handle }),
      ).resolves.toMatchObject({ title: "Ready" });
      await runtime.reconcile(new Set([provider]));
      expect(runtime.ui.list("p")).toEqual([]);
      expect(cleanup).toHaveBeenCalledTimes(1);
      expect(runtime.available(provider)).toBe(true);
      await expect(
        call({ operation: "renderView", mount: mount.id, handle }),
      ).rejects.toThrow();
      await runtime.reconcile(enabled);
      expect(
        runtime.slots.catalogSlot(slotId, 2, "p").contributions,
      ).toHaveLength(1);
      expect(
        runtime.slots.catalogSlot(slotId, 2, "p").contributions[0]?.generation,
      ).not.toBe(snapshot.contributions[0]?.generation);
    } finally {
      await runtime.close();
    }
  });

  it("mounts a legacy executable and a component in one sidebar without granting executable behavior to component handles", async () => {
    const runtime = new PluginRuntime(
      [],
      () => true,
      async () => "unused",
    );
    const owner = "yomni.app-conversations";
    const slot = owner + ".sidebar-footer";
    const slots = [
      {
        id: slot,
        version: 1,
        kind: { id: "yomni.ui.floating-widget", version: 1 },
      },
    ];
    const native = portable("example.actions.old");
    const direct = {
      id: "example.actions.widget",
      target: { slot, version: 1 },
      content: { component: { module: "main", export: "default" }, props: {} },
    };
    const add = (
      id: string,
      declarations: NonNullable<
        import("@yomni/contracts").PluginManifest["declarations"]
      >,
      activate: () => import("@yomni/contracts").PluginContributions,
    ) =>
      runtime.add({
        manifest: parsePluginManifest({
          id,
          name: id,
          version: "1.0.0",
          apiVersion: 1,
          main: "embedded",
          permissions: [],
          declarations,
        }),
        load: async () => ({ activate: async () => activate() }),
      });
    try {
      add(owner, { provides: { slots } }, () => ({ slots }));
      add(
        "example.actions",
        {
          provides: { ui: [{ id: native.id, slot: native.slot }] },
          consumes: { slots: [direct] },
        },
        () => ({ ui: [native], slotContributions: [direct] }),
      );
      await runtime.reconcile(new Set([owner, "example.actions"]));
      const actual = runtime.slots.resolve(owner, slot, {}, "p");
      expect(actual.mode).toBe("ui");
      expect(actual.matches.map((m) => m.contribution.id)).toEqual([
        native.id,
        direct.id,
      ]);
      expect(actual.matches[0]?.contribution.content.descriptor).toMatchObject({
        id: native.id,
        slotId: slot,
      });
      expect(actual.matches[1]?.presentation).toBeUndefined();
    } finally {
      await runtime.close();
    }
  });

  it("routes SDK compatibility and position reads through the scoped slot directory", async () => {
    const descriptor = {
      id: "fixture.footer",
      owner: "fixture",
      slot: "yomni.sidebar.footer.action",
    };
    const call = vi.fn(async () => ({
      revision: 1,
      contributions: [
        {
          id: descriptor.id,
          owner: "fixture",
          generation: 2,
          content: { descriptor },
        },
      ],
      diagnostics: [],
    }));
    const handle = { call } as unknown as ServiceHandle;
    const client = new PluginCatalogClient({
      catalog: handle,
      configuration: handle,
      management: handle,
      assets: handle,
    }).withScope({ projectId: "p", sessionId: "s" });
    await expect(client.ui()).resolves.toEqual([descriptor]);
    expect(call).toHaveBeenLastCalledWith(
      "slotCatalog",
      { kind: UI_DESCRIPTOR_KIND },
      { projectId: "p", sessionId: "s" },
    );
    await client.uiDirectory("yomni.ui.panel");
    expect(call).toHaveBeenLastCalledWith(
      "slotCatalog",
      { kind: { id: "yomni.ui.panel", version: 1 } },
      { projectId: "p", sessionId: "s" },
    );
  });
});
