import { AppearanceIcon } from "@yomni/ui/icon-appearance";
import { ProjectCreateDialog } from "./ProjectCreateDialog";
import { useRef, useState } from "react";
import { Check, Folder, Server, Plus, X, Search } from "@yomni/ui/icons";
import { InlineChoiceTrigger } from "@yomni/ui/conversation-welcome";
import { PopoverMorph } from "@yomni/ui/popover-morph";
import { MenuAction, MenuPanel, MenuSurface } from "@yomni/ui/menu";
import type { ProjectSnapshot } from "@yomni/contracts";
import { useTranslation } from "react-i18next";
import "./projects.css";

/** Shares the sidebar's project state and selection operation. */
export function ComposerProjectPicker({
  variant = "composer",
  snapshot,
  busy,
  onSelectProject,
  onProjectAdded,
}: {
  variant?: "inline" | "composer";
  snapshot: ProjectSnapshot;
  busy: boolean;
  perform: (action: () => Promise<void>) => Promise<void>;
  onSelectProject: (id: string) => void;
  onProjectAdded?: ((id: string) => void) | undefined;
}): React.JSX.Element {
  const { t } = useTranslation("core");
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const active = snapshot.items.find(
    (project) => project.id === snapshot.activeId,
  );
  const independent = !active;
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  return (
    <div className="composer-project-picker">
      <InlineChoiceTrigger
        buttonRef={trigger}
        disabled={busy}
        label={t("project.conversationLocation")}
        popup="dialog"
        className={
          variant === "composer" ? "composer-project-trigger" : undefined
        }
        variant={variant === "composer" ? "compact" : "inline"}
        icon={
          variant === "composer" ? (
            <AppearanceIcon
              value={active?.appearance}
              size={15}
              fallback={
                active?.source === "ssh" ? (
                  <Server size={15} />
                ) : (
                  <Folder size={15} />
                )
              }
            />
          ) : undefined
        }
        open={open}
        onOpenChange={setOpen}
      >
        {independent
          ? t("project.choose")
          : active
            ? active.name
            : t("project.choose")}
      </InlineChoiceTrigger>
      <PopoverMorph
        open={open}
        onOpenChange={setOpen}
        anchor={trigger.current}
        align="start"
        className={`composer-project-popover yomni-inline-choice-popover yomni-menu-popover yomni-menu-dropdown${variant === "composer" ? " yomni-inline-choice-compact-popover" : ""}`}
      >
        <MenuSurface
          className="composer-project-options"
          role="dialog"
          aria-label={t("project.conversationLocation")}
        >
          <MenuPanel label={t("project.conversationLocation")}>
            <label className="composer-project-search">
              <Search size={16} />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={t("project.search")}
                aria-label={t("project.search")}
              />
            </label>
            <div className="yomni-menu-separator" role="separator" />
            {snapshot.items
              .filter((project) =>
                project.name
                  .toLocaleLowerCase()
                  .includes(search.toLocaleLowerCase()),
              )
              .map((project) => (
                <MenuAction
                  key={project.id}
                  icon={
                    <AppearanceIcon
                      value={project.appearance}
                      size={15}
                      fallback={
                        project.source === "ssh" ? (
                          <Server size={15} />
                        ) : (
                          <Folder size={15} />
                        )
                      }
                    />
                  }
                  trailing={
                    project.id === snapshot.activeId ? (
                      <Check size={14} />
                    ) : undefined
                  }
                  disabled={busy}
                  onSelect={() => {
                    close();
                    onSelectProject(project.id);
                  }}
                >
                  {project.name}
                </MenuAction>
              ))}
            <div className="yomni-menu-separator" role="separator" />
            <MenuAction
              icon={<Plus size={15} />}
              disabled={busy}
              onSelect={() => {
                close();
                setAdding(true);
              }}
            >
              {t("project.add")}
            </MenuAction>
            {!independent && (
              <MenuAction
                icon={<X size={15} />}
                disabled={busy}
                onSelect={() => {
                  close();
                  onSelectProject("independent");
                }}
              >
                {t("project.noProject")}
              </MenuAction>
            )}
          </MenuPanel>
        </MenuSurface>
      </PopoverMorph>
      {adding && (
        <ProjectCreateDialog
          close={() => setAdding(false)}
          added={onProjectAdded}
        />
      )}
    </div>
  );
}
