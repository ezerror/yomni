import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { SidebarFooter } from "../src/application/SidebarFooter";
import type { PluginSlotItem } from "@yomni/contracts";

const footer = vi.hoisted(() => ({ mount: vi.fn() }));
vi.mock("../src/ApplicationContribution", () => ({
  useApplicationContributions: footer.mount,
}));
vi.mock("../src/features/plugin-ui/PluginUiProvider", async (load) => ({
  ...(await load<
    typeof import("../src/features/plugin-ui/PluginUiProvider")
  >()),
  PluginUiProvider: ({ children }: React.PropsWithChildren) => children,
}));
vi.mock("../src/features/plugin-ui/PluginDocument", () => ({
  PluginDocument: ({ id }: { id: string }) => <button>{id}</button>,
}));

it("renders component and portable footer actions in one ordered slot", () => {
  const component = {
    id: "accounts.menu",
    handle: "a",
    owner: "accounts",
    content: { order: 80 },
  };
  const portable = {
    id: "clock.footer",
    handle: "b",
    owner: "clock",
    content: {
      renderer: "clock.footer",
      descriptor: { id: "clock.footer", owner: "clock" },
    },
  };
  const render = vi.fn(([item]: PluginSlotItem[]) => (
    <button>{item!.id}</button>
  ));
  footer.mount.mockReturnValue({ items: [portable, component], render });
  const html = renderToStaticMarkup(
    <SidebarFooter
      projectId="p"
      sessionId="s"
      onSettings={() => {}}
      openConversation={async () => true}
    />,
  );
  expect(footer.mount.mock.calls).toEqual([
    [
      {
        slot: "yomni.app-conversations.sidebar-footer",
        context: { projectId: "p", sessionId: "s" },
      },
    ],
  ]);
  expect(html.match(/accounts\.menu|clock\.footer/g)).toEqual([
    "accounts.menu",
    "clock.footer",
  ]);
  expect(
    render.mock.calls.map(([items]) => items.map((item) => item.id)),
  ).toEqual([["accounts.menu"]]);
});
