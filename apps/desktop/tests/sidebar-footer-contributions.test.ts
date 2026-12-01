import { expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import type {
  PluginKindDefinition,
  PluginSlotContribution,
  PluginSlotDefinition,
} from "@yomni/contracts";
import { SlotRegistry } from "../../../packages/plugin-host/src/slots/slot-registry";

it("composes built-in and independent footer entries through one slot and revokes disabled contributors", async () => {
  const disabled = new Set<string>();
  const registry = new SlotRegistry((owner) => !disabled.has(owner));
  const application = JSON.parse(
    await readFile("../../plugins/workbench/yomni-manifest.json", "utf8"),
  ).declarations.provides;
  const conversations = JSON.parse(
    await readFile(
      "../../plugins/conversation-views/yomni-manifest.json",
      "utf8",
    ),
  ).declarations.provides;
  const uiSlots = conversations.slots as PluginSlotDefinition[];
  registry.register(
    "yomni.app-shell",
    application.kinds as readonly PluginKindDefinition[],
    application.slots,
    [],
  );
  const footer = uiSlots.filter((s) => s.id.endsWith("sidebar-footer"));
  expect(footer).toHaveLength(1);
  expect(
    uiSlots.some((s) =>
      /\.(account-menu|tasks-entry|updates-entry)$/.test(s.id),
    ),
  ).toBe(false);
  registry.register(
    "yomni.app-conversations",
    [],
    footer as readonly PluginSlotDefinition[],
    [],
  );
  const contributors = [
    { name: "user-accounts" },
    { name: "updates", statusSide: "end" },
    { name: "usage", statusSide: "start" },
    { name: "plugin-manager", statusSide: "end" },
  ];
  const statusPrefix = "yomni.app-shell.status-bar.";
  for (const { name, statusSide } of contributors) {
    const manifest = JSON.parse(
      await readFile(`../../plugins/${name}/yomni-manifest.json`, "utf8"),
    );
    const entries = manifest.declarations.consumes.slots.filter(
      (s: PluginSlotContribution) =>
        ("kind" in s.target && s.target.kind === footer[0]!.kind.id) ||
        ("slot" in s.target && s.target.slot.startsWith(statusPrefix)),
    );
    expect(entries, name).toHaveLength(1);
    if (statusSide) {
      expect(entries[0].target).toEqual({
        slot: statusPrefix + statusSide,
        version: 1,
      });
      expect(entries[0].content.defaultPlacement).not.toBe("hidden");
    } else {
      expect(entries[0].target).toEqual({
        kind: footer[0]!.kind.id,
        version: 1,
      });
    }
    registry.register(`yomni.${name}`, [], [], entries);
  }
  for (const statusSide of ["start", "end"]) {
    const status = registry.resolve(
      "yomni.app-shell",
      statusPrefix + statusSide,
      {},
      "",
    );
    const owners = contributors
      .filter((entry) => entry.statusSide === statusSide)
      .map(({ name }) => `yomni.${name}`);
    expect(status.matches.map((item) => item.owner).sort()).toEqual(
      owners.sort(),
    );
    expect(status.diagnostics).toEqual([]);
  }
  const independent: PluginSlotContribution = {
    id: "example.intro.controls",
    target: { kind: footer[0]!.kind.id, version: 1 },
    content: {
      component: { module: "controls", export: "default" },
      props: {},
      order: 40,
    },
  };
  const remove = registry.register("example.intro", [], [], [independent]);
  const resolve = () =>
    registry.resolve(
      "yomni.app-conversations",
      footer[0]!.id,
      { sessionId: "conversation-a" },
      "",
    );
  expect(resolve().mode).toBe("ui");
  const sidebarCount = contributors.filter(
    ({ statusSide }) => !statusSide,
  ).length;
  expect(resolve().matches).toHaveLength(sidebarCount + 1);
  disabled.add("example.intro");
  expect(resolve().matches).toHaveLength(sidebarCount);
  disabled.delete("example.intro");
  expect(resolve().matches).toHaveLength(sidebarCount + 1);
  remove();
  expect(resolve().matches).toHaveLength(sidebarCount);
  expect(resolve().diagnostics).toEqual([]);
});
