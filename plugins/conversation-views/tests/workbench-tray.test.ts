import { expect, it } from "vitest";
import type { ConversationWorkflowSummary } from "@anypal/contracts/conversation-workflow";
import type { TFunction } from "i18next";
import {
  workbenchConversationGroups,
  workbenchTrayMenu,
} from "../ui/app/workbench-tray";

const t = ((key: string) => key) as TFunction<"core">;
const item = (id: string, rest = {}) =>
  ({ id, title: id, updatedAt: id, ...rest }) as ConversationWorkflowSummary;
it("keeps running, pinned and recent shortcuts sorted and excludes removed, archived and hidden conversations", () => {
  const conversations = [
    item("1", { pinned: true }),
    item("2", { run: { status: "running" } }),
    item("3", { archived: true }),
    item("4", { hidden: true }),
    item("5", { deletedAt: "now" }),
  ];
  expect(
    workbenchConversationGroups(conversations, t).map((group) =>
      group.items.map((item) => item.id),
    ),
  ).toEqual([["2"], ["1"], ["2", "1"]]);
});

it("keeps native tray navigation, escaped conversation titles and remembered close choices", () => {
  const menu = workbenchTrayMenu(
    [
      item("1", { title: "Research & notes", pinned: true }),
      item("2", { run: { status: "running" } }),
      item("3", { hidden: true }),
    ],
    "hide",
    true,
    t,
  );
  expect(menu[0]).toEqual({ id: "show", label: "tray.open" });
  expect(menu).toContainEqual({
    id: "conversation:1",
    label: "Research && notes",
  });
  expect(menu).toContainEqual({ id: "conversation:2", label: "2" });
  expect(menu.some((entry) => entry.id === "conversation:3")).toBe(false);
  expect(menu).toContainEqual({
    id: "new-conversation",
    label: "tray.newConversation",
  });
  expect(
    menu.find((entry) => entry.label === "tray.whenClosing")?.submenu,
  ).toEqual([
    { id: "close:ask", label: "tray.ask", radio: true, checked: false },
    { id: "close:hide", label: "tray.hide", radio: true, checked: true },
    { id: "close:exit", label: "tray.exit", radio: true, checked: false },
  ]);
  expect(menu.at(-1)).toEqual({ id: "quit", label: "close.exit" });
});

it("keeps open and exit available without a signed-in account", () => {
  expect(workbenchTrayMenu([item("1")], "ask", false, t)).toEqual([
    { id: "show", label: "tray.open" },
    { separator: true },
    { id: "quit", label: "close.exit" },
  ]);
});
