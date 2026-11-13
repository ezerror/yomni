import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { PluginUiDescriptor } from "@yomni/contracts";
import { ActivityBar } from "../src/application/ActivityBar";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "en" }, t: (key: string) => key }),
}));

it("keeps contributed and application navigation interleaved in the saved sidebar order", () => {
  const html = renderToStaticMarkup(
    <ActivityBar
      items={
        [
          { id: "channel", workbench: { title: "Channels" } },
          { id: "schedule", workbench: { title: "Schedule" } },
        ] as PluginUiDescriptor[]
      }
      entries={[
        { id: "plugins", title: "Plugins" },
        { id: "connectors", title: "Connectors" },
      ]}
      order={[
        "connectors",
        "schedule",
        "plugins",
        "channel",
        "inactive",
        "schedule",
      ]}
      active="schedule"
      onNewConversation={() => {}}
      onSettings={() => {}}
      onWorkbench={() => {}}
    />,
  );
  expect(
    [...html.matchAll(/data-workbench-id="([^"]+)"/g)].map((match) => match[1]),
  ).toEqual(["connectors", "schedule", "plugins", "channel"]);
  expect(html).toContain('aria-current="page" data-workbench-id="schedule"');
});
