import {
  ChevronDown,
  Check,
  Clock,
  Folder,
  MessagesSquare,
} from "@anypal/ui/icons";
import { PopoverMorph } from "@anypal/ui/popover-morph";
import { MenuPanel, MenuAction } from "@anypal/ui/menu";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ProjectSnapshot } from "@anypal/contracts";
import { projectLabel } from "../projects/project-label";

export function ConversationScopePicker({
  value,
  projects,
  onChange,
}: {
  value: string;
  projects: ProjectSnapshot["items"];
  onChange: (scope: string) => void;
}): React.JSX.Element {
  const { t } = useTranslation("core");
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const options = [
    { id: "recent", label: t("conversations.recentScope"), icon: Clock },
    {
      id: "independent",
      label: t("conversations.unassignedScope"),
      icon: MessagesSquare,
    },
    ...projects.map((project) => ({
      id: project.id,
      label: projectLabel(project, t),
      icon: Folder,
    })),
  ];
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="conversation-scope-trigger"
        aria-label={t("conversations.scope")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {options.find((option) => option.id === value)?.label ??
          t("conversations.recentScope")}
        <ChevronDown size={12} />
      </button>
      <PopoverMorph
        open={open}
        onOpenChange={setOpen}
        anchor={anchor.current}
        align="start"
      >
        <MenuPanel label={t("conversations.scope")}>
          {options.map((option, index) => {
            const Icon = option.id === value ? Check : option.icon;
            return (
              <div key={option.id}>
                {index === 2 && (
                  <div className="mu-menu-separator" role="separator" />
                )}
                <MenuAction
                  icon={<Icon size={16} />}
                  onSelect={() => {
                    setOpen(false);
                    onChange(option.id);
                  }}
                >
                  {option.label}
                </MenuAction>
              </div>
            );
          })}
        </MenuPanel>
      </PopoverMorph>
    </>
  );
}
