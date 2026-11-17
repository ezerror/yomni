import React from "react";
import { MenuAction, MenuPanel, PopoverMorph } from "@yomni/ui";
import { resolveLocale } from "@yomni/contracts";
const messages = {
  en: {
    title: "Tab actions",
    close: "Close",
    others: "Close others",
    right: "Close to the right",
    all: "Close all",
  },
  zh: {
    title: "标签操作",
    close: "关闭",
    others: "关闭其他",
    right: "关闭右侧",
    all: "全部关闭",
  },
};
export function TabActionsMenu({
  anchor,
  locale,
  onClose,
  onSelect,
}: {
  anchor: { x: number; y: number };
  locale: string;
  onClose(): void;
  onSelect(action: "close" | "others" | "right" | "all"): void;
}) {
  const text =
    messages[
      resolveLocale(locale, Object.keys(messages)) as keyof typeof messages
    ];
  return (
    <PopoverMorph
      open
      anchor={anchor}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      className="yomni-menu-popover yomni-menu-context"
    >
      <MenuPanel label={text.title}>
        {(
          [
            ["close", text.close],
            ["others", text.others],
            ["right", text.right],
            ["all", text.all],
          ] as const
        ).map(([action, title]) => (
          <MenuAction
            key={action}
            onSelect={() => {
              onClose();
              onSelect(action);
            }}
          >
            {title}
          </MenuAction>
        ))}
      </MenuPanel>
    </PopoverMorph>
  );
}
