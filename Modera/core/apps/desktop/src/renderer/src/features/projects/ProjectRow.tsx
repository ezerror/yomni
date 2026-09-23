import { useEffect, useRef, useState } from "react";
import {
  Folder,
  FolderOpen,
  MoreHorizontal,
  Pencil,
  Trash2,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ProjectSnapshot } from "@modera/contracts";
import { ProjectRemoveDialog } from "./ProjectRemoveDialog";

export function ProjectRow({
  project,
  active,
  busy,
  perform,
}: {
  project: ProjectSnapshot["items"][number];
  active: boolean;
  busy: boolean;
  perform(action: () => Promise<void>): Promise<void>;
}): React.JSX.Element {
  const { t } = useTranslation("core");
  const [menu, setMenu] = useState(false);
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [name, setName] = useState(project.name);
  const [openers, setOpeners] = useState<
    readonly { id: string; label: string }[]
  >([]);
  useEffect(() => {
    if (!menu) return;
    let cancelled = false;
    void window.modera.projects
      .openers(project.id)
      .then((items) => {
        if (!cancelled) setOpeners(items);
      })
      .catch(() => {
        if (!cancelled) setOpeners([]);
      });
    return () => {
      cancelled = true;
    };
  }, [menu, project.id]);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setMenu(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(false);
    };
    window.addEventListener("pointerdown", outside);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("pointerdown", outside);
      window.removeEventListener("keydown", escape);
    };
  }, [menu]);
  return (
    <div className="project-row-wrap" ref={root}>
      <div
        className={`project-row ${active ? "active" : ""}`}
        onContextMenu={(event) => {
          event.preventDefault();
          setMenu(true);
        }}
      >
        {editing ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (name.trim()) {
                void perform(() =>
                  window.modera.projects.rename(project.id, name.trim()),
                );
                setEditing(false);
              }
            }}
          >
            <input
              autoFocus
              value={name}
              maxLength={80}
              aria-label={t("project.name")}
              onFocus={(event) => event.target.select()}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") setEditing(false);
              }}
            />
            <button disabled={busy || !name.trim()}>
              {t("project.confirm")}
            </button>
          </form>
        ) : (
          <>
            <button
              className="project-select"
              title={project.path}
              aria-current={active ? "true" : undefined}
              disabled={busy}
              onClick={() =>
                void perform(() =>
                  window.modera.projects.select(project.id),
                )
              }
            >
              {active ? <FolderOpen size={15} /> : <Folder size={15} />}
              <span>{project.name}</span>
            </button>
            <button
              className="project-more"
              aria-label={t("project.actions")}
              aria-expanded={menu}
              onClick={() => setMenu(!menu)}
            >
              <MoreHorizontal size={15} />
            </button>
          </>
        )}
      </div>
      {menu && (
        <div
          className="project-menu"
          role="group"
          aria-label={t("project.actions")}
        >
          <button
            disabled={busy}
            onClick={() => {
              setMenu(false);
              void perform(() => window.modera.projects.reveal(project.id));
            }}
          >
            <FolderOpen size={14} />
            {t("project.reveal")}
          </button>
          {openers.map((opener) => (
            <button
              key={opener.id}
              disabled={busy}
              onClick={() => {
                setMenu(false);
                void perform(() =>
                  window.modera.projects.openWith(project.id, opener.id),
                );
              }}
            >
              <FolderOpen size={14} />
              {t("project.openWith", { editor: opener.label })}
            </button>
          ))}
          <button
            disabled={busy}
            onClick={() => {
              setMenu(false);
              setName(project.name);
              setEditing(true);
            }}
          >
            <Pencil size={14} />
            {t("project.rename")}
          </button>
          <button
            disabled={busy || project.source === "builtin"}
            className="danger-text"
            onClick={() => {
              setMenu(false);
              setRemoving(true);
            }}
          >
            <Trash2 size={14} />
            {t("project.remove")}
          </button>
        </div>
      )}
      {removing && (
        <ProjectRemoveDialog
          name={project.name}
          close={() => setRemoving(false)}
          confirm={() => {
            setRemoving(false);
            void perform(() => window.modera.projects.remove(project.id));
          }}
        />
      )}
    </div>
  );
}
