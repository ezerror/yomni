import { useState } from "react";
import { FolderPlus, FolderOpen } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ProjectSnapshot } from "@modera/contracts";
import { AnimatedSidebarGroup, ChatToolbarButton } from "@modera/ui";
import { ProjectRow } from "./ProjectRow";
import { projectApi } from "../../app/project-api";
import "./projects.css";

interface Props {
  selectedProject?: string | undefined;
  onSelectProject?: ((id: string) => void) | undefined;
  snapshot: ProjectSnapshot;
  busy: boolean;
  error: string;
  perform(action: () => Promise<void>): Promise<void>;
}
export function ProjectPicker({
  selectedProject,
  onSelectProject,
  snapshot,
  busy,
  error,
  perform,
}: Props): React.JSX.Element {
  const { t } = useTranslation("core");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  return (
    <>
      <AnimatedSidebarGroup
        className="project-picker"
        label={`${t("project.title")} ${snapshot.items.length}`}
        actions={
          <>
            <ChatToolbarButton
              disabled={busy}
              aria-label={t("project.import")}
              title={t("project.import")}
              onClick={() =>
                void perform(() => window.modera.projects.importDirectory())
              }
            >
              <FolderOpen size={15} />
            </ChatToolbarButton>
            <ChatToolbarButton
              disabled={busy}
              aria-label={t("project.create")}
              title={t("project.create")}
              onClick={() => {
                setCreating(true);
                setName("");
              }}
            >
              <FolderPlus size={15} />
            </ChatToolbarButton>
          </>
        }
      >
        <div className="project-list">
          {snapshot.items.map((project) => (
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
        {creating && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (name.trim()) {
                void perform(() =>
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
