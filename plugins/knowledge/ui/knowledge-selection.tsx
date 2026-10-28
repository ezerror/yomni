import React from "react";
import type { PluginToolRendererProps } from "@anypal/contracts";
import { Menu, type MenuItem } from "@anypal/ui";
import { BookOpen, ChevronDown } from "lucide-react";

interface SelectionData {
  value: string;
  label: string;
  groups: { label: string; options: { value: string; label: string }[] }[];
}

export default function KnowledgeSelection({
  data,
  act,
  busy,
}: PluginToolRendererProps) {
  const selection = data as SelectionData | undefined;
  if (!selection) return null;
  const options = (
    items: SelectionData["groups"][number]["options"],
  ): MenuItem[] =>
    items.map((item) => ({
      label: item.label,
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
              label: group.label,
              children: options(group.options),
              separatorBefore: true,
            },
          ]
        : []
      : options(group.options),
  );
  return (
    <span className="knowledge-conversation-selector">
      <style>{`.knowledge-conversation-selector .knowledge-selection-menu{display:inline-flex}.knowledge-selection-menu>.mu-menu-trigger{position:static;display:inline-flex;align-items:center;gap:6px;width:auto;height:28px;padding:0 9px;transform:none;opacity:1;color:var(--mu-muted);border:1px solid var(--mu-line);background:var(--mu-card);border-radius:7px;font-size:12px}.knowledge-selection-menu>.mu-menu-trigger:hover{color:var(--mu-ink);background:var(--mu-soft)}.knowledge-selection-menu>.mu-menu-trigger>span{max-width:230px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}`}</style>
      <Menu
        className="knowledge-selection-menu"
        label="选择知识库"
        popupPlacement="above-start"
        triggerContent={
          <>
            <BookOpen size={13} strokeWidth={1.5} />
            <span>知识库 · {selection.label}</span>
            <ChevronDown size={12} />
          </>
        }
        items={items}
      />
    </span>
  );
}
