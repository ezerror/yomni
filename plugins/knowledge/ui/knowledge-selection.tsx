import { knowledgeText } from "./i18n.ts";
import React from "react";
import type { PluginToolRendererProps } from "@yomni/contracts";
import { Menu, type MenuItem } from "@yomni/ui";
import { BookOpen, ChevronDown } from "@yomni/ui/icons";

interface SelectionData {
  value: string;
  label: string;
  groups: { label: string; options: { value: string; label: string }[] }[];
}

export default function KnowledgeSelection({
  data,
  act,
  busy,
  locale,
}: PluginToolRendererProps) {
  const t = (message: string) => knowledgeText(locale, message);
  const common: Record<string, string> = {
    all: "All libraries",
    project: "All project libraries",
    shared: "All shared libraries",
    none: "No libraries",
  };
  const selection = data as SelectionData | undefined;
  if (!selection) return null;
  const options = (
    items: SelectionData["groups"][number]["options"],
  ): MenuItem[] =>
    items.map((item) => ({
      label: common[item.value] ? t(common[item.value]!) : item.label,
      checked: selection.value === item.value,
      disabled: !!busy,
      onSelect: () => {
        void act?.("choose", item.value);
      },
    }));
  const items: MenuItem[] = selection.groups.flatMap((group) =>
    group.label
      ? group.options.length
        ? [
            {
              label: t(
                group.label === "项目"
                  ? "Project"
                  : group.label === "共享"
                    ? "Shared"
                    : group.label,
              ),
              children: options(group.options),
              separatorBefore: true,
            },
          ]
        : []
      : options(group.options),
  );
  return (
    <span className="knowledge-conversation-selector">
      <style>{`.knowledge-conversation-selector .knowledge-selection-menu{display:inline-flex}.knowledge-selection-menu>.yomni-menu-trigger{position:static;display:inline-flex;align-items:center;gap:6px;width:auto;height:28px;padding:0 9px;transform:none;opacity:1;color:var(--yomni-muted);border:1px solid var(--yomni-line);background:var(--yomni-card);border-radius:7px;font-size:12px}.knowledge-selection-menu>.yomni-menu-trigger:hover{color:var(--yomni-ink);background:var(--yomni-soft)}.knowledge-selection-menu>.yomni-menu-trigger>span{max-width:230px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}`}</style>
      <Menu
        className="knowledge-selection-menu"
        label={t("Choose libraries")}
        popupPlacement="above-start"
        triggerContent={
          <>
            <BookOpen size={13} />
            <span>
              {t("Knowledge ·")}{" "}
              {common[selection.value]
                ? t(common[selection.value]!)
                : selection.label}
            </span>
            <ChevronDown size={12} />
          </>
        }
        items={items}
      />
    </span>
  );
}
