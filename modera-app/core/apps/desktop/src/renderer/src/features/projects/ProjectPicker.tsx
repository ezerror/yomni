import { useState } from "react";
import { FolderPlus, FolderOpen } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ProjectSnapshot } from "@modera/contracts";
import { ProjectRow } from "./ProjectRow";
import "./projects.css";

interface Props {
  snapshot: ProjectSnapshot;
  busy: boolean;
  error: string;
  perform(action: () => Promise<void>): Promise<void>;
}
export function ProjectPicker({
  snapshot,
  busy,
  error,
  perform,
}: Props): React.JSX.Element {
  const { t } = useTranslation("core");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  return (
    <section className="project-picker" aria-label={t("project.title")}>
      <div className="project-heading">
        <span>
          {t("project.title")} <small>{snapshot.items.length}</small>
        </span>
        <div>
          <button
            disabled={busy}
            title={t("project.import")}
            onClick={() =>
              void perform(() => window.modera.projects.importDirectory())
            }
          >
            <FolderOpen size={15} />
          </button>
          <button
            disabled={busy}
            title={t("project.create")}
            onClick={() => {
              setCreating(true);
              setName("");
            }}
          >
            <FolderPlus size={15} />
          </button>
        </div>
      </div>
      <div className="project-list">
        {snapshot.items.map((project) => (
          <ProjectRow
            key={project.id}
            project={project}
            active={project.id === snapshot.activeId}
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
    </section>
  );
}
