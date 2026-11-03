import type { PlatformTrayItem } from "@anypal/contracts/platform-tray";
import type { ConversationWorkflowSummary } from "@anypal/contracts/conversation-workflow";
import type { TFunction } from "i18next";
import type { CloseBehavior } from "./window-preferences";

export const TRAY_CONVERSATION_PREFIX = "conversation:";
export const WORKBENCH_OPEN_CONVERSATION = "pal.workbench.open-conversation";

export function workbenchConversationGroups(
  conversations: readonly ConversationWorkflowSummary[],
  t: TFunction<"core">,
) {
  const visible = conversations
    .filter((item) => !item.deletedAt && !item.archived && !item.hidden)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return [
    {
      label: t("tray.running"),
      items: visible.filter(
        (item) =>
          item.run &&
          ["starting", "running", "pause-requested", "paused"].includes(
            item.run.status,
          ),
      ),
    },
    { label: t("tray.pinned"), items: visible.filter((item) => item.pinned) },
    { label: t("tray.recent"), items: visible.slice(0, 12) },
  ];
}

export function workbenchJumpList(
  conversations: readonly ConversationWorkflowSummary[],
  signedIn: boolean,
  t: TFunction<"core">,
) {
  if (!signedIn) return [];
  return [
    ...workbenchConversationGroups(conversations, t)
      .filter((group) => group.items.length)
      .map((group) => ({
        title: group.label,
        items: group.items.slice(0, 6).map((item) => ({
          title: item.title.slice(0, 100),
          args: `--pal-task=${item.id}`,
        })),
      })),
    {
      type: "tasks" as const,
      title: "PAL",
      items: [{ title: t("tray.newConversation"), args: "--pal-new-chat" }],
    },
  ];
}

/** The workbench projects public conversation metadata into native menu data. */
export function workbenchTrayMenu(
  conversations: readonly ConversationWorkflowSummary[],
  behavior: CloseBehavior,
  signedIn: boolean,
  t: TFunction<"core">,
): PlatformTrayItem[] {
  const menu: PlatformTrayItem[] = [{ id: "show", label: t("tray.open") }];
  if (signedIn) {
    const groups = workbenchConversationGroups(conversations, t);
    const item = (
      conversation: ConversationWorkflowSummary,
    ): PlatformTrayItem => ({
      id: `${TRAY_CONVERSATION_PREFIX}${conversation.id}`,
      label: conversation.title.replaceAll("&", "&&"),
    });
    for (const group of groups) {
      menu.push({ separator: true }, { label: group.label, enabled: false });
      menu.push(...group.items.slice(0, 3).map(item));
      if (!group.items.length)
        menu.push({ label: t("tray.empty"), enabled: false });
      if (group.items.length > 3)
        menu.push({
          label: t("tray.more"),
          submenu: group.items.slice(3, 30).map(item),
        });
    }
    menu.push(
      { separator: true },
      { id: "new-conversation", label: t("tray.newConversation") },
      {
        label: t("tray.whenClosing"),
        submenu: (["ask", "hide", "exit"] as const).map((value) => ({
          id: `close:${value}`,
          label: t(`tray.${value}`),
          radio: true,
          checked: value === behavior,
        })),
      },
    );
  }
  menu.push({ separator: true }, { id: "quit", label: t("close.exit") });
  return menu;
}
