import { expect, it } from "vitest";
import type { PluginUiDescriptor } from "@yomni/contracts";
import { defaultPanel } from "../src/features/panels/default-panel";

const panel = (id: string, order: number): PluginUiDescriptor => ({
  id,
  owner: id,
  slot: "yomni.ui.panel",
  launcher: { title: id, defaultRegion: "bottom", defaultOrder: order },
});

it("selects empty-region defaults solely from public metadata with deterministic priority", () => {
  const entries = [
    panel("example.z", 0),
    panel("example.a", 0),
    panel("example.priority", -1),
    { ...panel("example.other-outlet", -2), slotId: "example.private-panels" },
  ];
  expect(defaultPanel(entries, "bottom")?.id).toBe("example.priority");
  expect(defaultPanel(entries.slice(0, 2), "bottom")?.id).toBe("example.a");
  expect(defaultPanel(entries, "right")).toBeUndefined();
  expect(
    defaultPanel(
      [
        {
          id: "yomni.terminal.panel",
          owner: "yomni.terminal",
          slot: "yomni.ui.panel",
        },
      ],
      "bottom",
    ),
  ).toBeUndefined();
  expect(entries[0]?.id).toBe("example.z");
});
