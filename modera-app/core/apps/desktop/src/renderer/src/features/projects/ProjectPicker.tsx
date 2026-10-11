import { useRef, useState } from "react";
import { Plus, FolderPlus, FolderOpen } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ProjectSnapshot } from "@modera/contracts";
import {
  AnimatedSidebarGroup,
  MenuAction,
  MenuPanel,
  PopoverMorph,
} from "@modera/ui";
import { ProjectRow } from "./ProjectRow";
import "./projects.css";

interface Props {
  selectedProject?: string | undefined;
  onSelectProject?: ((id: string) => void) | undefined;
  snapshot: ProjectSnapshot;
  busy: boolean;
  error: string;
  perform(action: () => Promise<void>): Promise<void>;
  onProjectAdded?: ((id: string) => void) | undefined;
}
export function ProjectPicker({
  selectedProject,
  onSelectProject,
  snapshot,
  busy,
  error,
  perform,
  onProjectAdded,
}: Props): React.JSX.Element {
  const { t } = useTranslation("core");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [adding, setAdding] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const preview = snapshot.items.slice(0, 3);
  const selected = snapshot.items.find((item) => item.id === selectedProject);
  if (selected && !preview.some((item) => item.id === selected.id))
    preview.splice(2, 1, selected);
  const visibleProjects = showAll ? snapshot.items : preview;
  const addProject = (action: () => Promise<void>) =>
    perform(async () => {
      await action();
      const next = await window.modera.projects.list();
      if (
        next.activeId !== snapshot.activeId ||
        next.items.length !== snapshot.items.length
      )
        onProjectAdded?.(next.activeId);
    });
  return (
    <>
      <AnimatedSidebarGroup
        className="project-picker"
        label={t("project.title")}
        actions={
          <>
            <button
              type="button"
              className="mu-chat-toolbar-button"
              disabled={busy}
              ref={anchor}
              aria-label={t("project.add")}
              aria-haspopup="menu"
              aria-expanded={adding}
              title={t("project.add")}
              onClick={() => setAdding(!adding)}
            >
              <Plus size={16} />
            </button>
          </>
        }
      >
        <div className="project-list" id="sidebar-projects">
          {visibleProjects.map((project) => (
            <ProjectRow
              key={project.id}
              project={project}
              active={
                project.id ===
                (onSelectProject ? selectedProject : snapshot.activeId)
              }
              onSelect={onSelectProject}
              busy={busy}
              perform={perform}
            />
          ))}
        </div>
        {snapshot.items.length > 3 && (
          <button
            className="project-list-more"
            type="button"
            aria-expanded={showAll}
            aria-controls="sidebar-projects"
            onClick={() => setShowAll(!showAll)}
          >
            {t(showAll ? "project.showLess" : "project.showAll")}
          </button>
        )}
        <PopoverMorph
          open={adding}
          onOpenChange={setAdding}
          anchor={anchor.current}
        >
          <MenuPanel label={t("project.add")}>
            <MenuAction
              icon={<FolderPlus size={16} />}
              disabled={busy}
              onSelect={() => {
                setAdding(false);
                setCreating(true);
                setName("");
              }}
            >
              {t("project.create")}
            </MenuAction>
            <MenuAction
              icon={<FolderOpen size={16} />}
              disabled={busy}
              onSelect={() => {
                setAdding(false);
                void addProject(() => window.modera.projects.importDirectory());
              }}
            >
              {t("project.import")}
            </MenuAction>
          </MenuPanel>
        </PopoverMorph>
        {creating && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (name.trim()) {
                void addProject(() =>
                  window.modera.projects.createDirectory(name.trim()),
                );
                setCreating(false);
              }
            }}
          >
            <input
              autoFocus
              maxLength={80}
              value={name}
              aria-label={t("project.name")}
              placeholder={t("project.name")}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") setCreating(false);
              }}
            />
            <button disabled={!name.trim() || busy}>
              {t("project.confirm")}
            </button>
          </form>
        )}
        {error && <p role="alert">{error}</p>}
      </AnimatedSidebarGroup>
    </>
  );
}
