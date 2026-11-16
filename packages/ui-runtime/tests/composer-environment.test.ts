import { describe, expect, it, vi } from "vitest";
import type { PluginUiDescriptor, PluginUiView } from "@yomni/contracts";
import {
  environmentRefreshKey,
  loadEnvironmentViews,
} from "../src/features/plugin-ui/composer-environment";

const descriptor = (id: string, owner = id): PluginUiDescriptor => ({
  id,
  owner,
  slot: "yomni.composer.environment",
  requiredPermissions: [],
  actions: ["toggle"],
});

describe("environment refresh admission", () => {
  it("ignores unrelated notifications and equivalent fresh directory objects", () => {
    const items = [
      descriptor("one", "owner.one"),
      descriptor("two", "owner.two"),
    ];
    const initial = environmentRefreshKey(items, {});
    const fresh = items.map((item) =>
      Object.fromEntries(Object.entries(item).reverse()),
    ) as unknown as PluginUiDescriptor[];
    expect(
      environmentRefreshKey(fresh, { "yomni.memory": 12, "yomni.channels": 4 }),
    ).toBe(initial);
    expect(environmentRefreshKey(fresh, { "owner.one": 1 })).not.toBe(initial);
    expect(environmentRefreshKey(fresh, { "owner.two": 1 })).not.toBe(initial);
    expect(environmentRefreshKey(fresh, { "*": 1 })).not.toBe(initial);
  });

  it("refreshes when contributions are added, removed, replaced or structurally changed", () => {
    const one = descriptor("one", "owner.one");
    const two = descriptor("two", "owner.two");
    const initial = environmentRefreshKey([one, two], {});
    for (const next of [
      [one],
      [one, two, descriptor("three")],
      [one, { ...two, owner: "replacement" }],
      [one, { ...two, actions: ["toggle", "branches"] }],
    ])
      expect(environmentRefreshKey(next, {})).not.toBe(initial);
  });

  it("keeps successful environment controls when another provider fails and recovers on retry", async () => {
    const items = [descriptor("healthy"), descriptor("broken")];
    const healthy: PluginUiView = { title: "Local", children: [] };
    const recovered: PluginUiView = { title: "Recovered", children: [] };
    const read = vi.fn(async (item: PluginUiDescriptor) => {
      if (item.id === "broken") throw new Error("Provider unavailable");
      return healthy;
    });
    expect(await loadEnvironmentViews(items, read)).toEqual({
      views: { healthy },
      failed: true,
    });
    expect(read).toHaveBeenCalledTimes(2);
    read.mockImplementation(async (item) =>
      item.id === "broken" ? recovered : healthy,
    );
    expect(await loadEnvironmentViews(items, read)).toEqual({
      views: { healthy, broken: recovered },
      failed: false,
    });
  });
});
