import { useApplicationPlatform } from "@anypal/plugin-sdk/application-react-context";
import { importProjectDirectory } from "../../app/project-actions";
import { useApplicationServices } from "@anypal/plugin-sdk/application-clients";
import { useRef, useState } from "react";
import { Check, ChevronDown, Folder, Plus, X, Search } from "@anypal/ui/icons";
import { InlineChoiceTrigger } from "@anypal/ui/conversation-welcome";
import { PopoverMorph } from "@anypal/ui/popover-morph";
import { MenuSurface } from "@anypal/ui/menu";
import type { ProjectSnapshot } from "@anypal/contracts";
import { useTranslation } from "react-i18next";
import "./projects.css";
import { projectLabel } from "./project-label";

/** Shares the sidebar's project state and selection operation. */
export function ComposerProjectPicker({
  variant = "composer",
  snapshot,
  busy,
  perform,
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
  const platform = useApplicationPlatform();
  const services = useApplicationServices();

  const { t } = useTranslation("core");
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const active = snapshot.items.find(
    (project) => project.id === snapshot.activeId,
  );
  const independent = snapshot.activeId === "independent";
  return (
    <div className="composer-project-picker">
      {variant === "inline" ? (
        <InlineChoiceTrigger
          buttonRef={trigger}
          disabled={busy}
          label={t("project.conversationLocation")}
          popup="dialog"
          open={open}
          onOpenChange={setOpen}
        >
          {independent
            ? t("project.choose")
            : active
              ? projectLabel(active, t)
              : t("project.choose")}
        </InlineChoiceTrigger>
      ) : (
        <button
          ref={trigger}
          type="button"
          className="composer-project-trigger"
          disabled={busy}
          aria-label={t("project.conversationLocation")}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <Folder size={16} />
          <span>
            {independent
              ? t("project.choose")
              : active
                ? projectLabel(active, t)
                : t("project.choose")}
          </span>
          <ChevronDown size={14} />
        </button>
      )}
      <PopoverMorph
        open={open}
        onOpenChange={setOpen}
        anchor={trigger.current}
        align="start"
        className="composer-project-popover mu-menu-popover mu-menu-dropdown"
      >
        <MenuSurface
          role="dialog"
          aria-label={t("project.conversationLocation")}
          className="composer-project-options"
        >
          <label className="composer-project-search">
            <Search size={16} />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t("project.search")}
              aria-label={t("project.search")}
            />
          </label>
          <hr className="composer-project-divider" />
          {snapshot.items
            .filter((project) =>
              projectLabel(project, t)
                .toLocaleLowerCase()
                .includes(search.toLocaleLowerCase()),
            )
            .map((project) => (
              <button
                key={project.id}
                type="button"
                disabled={busy}
                aria-pressed={project.id === snapshot.activeId}
                onClick={() => {
                  setOpen(false);
                  trigger.current?.focus();
                  onSelectProject(project.id);
                }}
              >
                <Folder size={16} />
                <span>{projectLabel(project, t)}</span>
                {project.id === snapshot.activeId && <Check size={16} />}
              </button>
            ))}
          <hr className="composer-project-divider" />
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setOpen(false);
              trigger.current?.focus();
              void perform(async () => {
                await importProjectDirectory(platform);
                const next = await services.projects.list();
                if (
                  next.activeId !== snapshot.activeId ||
                  next.items.length !== snapshot.items.length
                )
                  onProjectAdded?.(next.activeId);
              });
            }}
          >
            <Plus size={16} />
            <span>{t("project.add")}</span>
          </button>
          {!independent && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setOpen(false);
                onSelectProject("independent");
              }}
            >
              <X size={16} />
              <span>{t("project.noProject")}</span>
            </button>
          )}
        </MenuSurface>
      </PopoverMorph>
    </div>
  );
}
