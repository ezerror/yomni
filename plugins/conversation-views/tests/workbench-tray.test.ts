import { expect, it } from "vitest";
import type { ConversationWorkflowSummary } from "@anypal/contracts/conversation-workflow";
import type { TFunction } from "i18next";
import {
  workbenchConversationGroups,
  workbenchJumpList,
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
  expect(workbenchJumpList(conversations, true, t).at(-1)!.items).toEqual([
    { title: "tray.newConversation", args: "--pal-new-chat" },
  ]);
  expect(workbenchJumpList(conversations, true, t)[0]!.items[0]!.args).toBe(
    "--pal-task=2",
  );
  expect(workbenchJumpList(conversations, false, t)).toEqual([]);
});

it("puts the new-conversation action in standard Tasks without a custom PAL category", () => {
  expect(workbenchJumpList([], true, t)).toEqual([
    {
      type: "tasks",
      title: "PAL",
      items: [{ title: "tray.newConversation", args: "--pal-new-chat" }],
    },
  ]);
});
