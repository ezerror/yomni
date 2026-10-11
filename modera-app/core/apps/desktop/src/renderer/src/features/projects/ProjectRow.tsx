import { useEffect, useState } from "react";
import { Folder, FolderOpen, Pencil, Trash2 } from "lucide-react";
import { Menu, type MenuItem } from "@modera/ui";
import { useTranslation } from "react-i18next";
import type { ProjectSnapshot } from "@modera/contracts";
import { ProjectRemoveDialog } from "./ProjectRemoveDialog";
import { projectApi } from "../../app/project-api";
import { projectLabel } from "./project-label";

export function ProjectRow({
  project,
  active,
  busy,
  perform,
  onSelect,
}: {
  project: ProjectSnapshot["items"][number];
  active: boolean;
  busy: boolean;
  perform(action: () => Promise<void>): Promise<void>;
  onSelect?: ((id: string) => void) | undefined;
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
  const reveal = () =>
    void perform(() => window.modera.projects.reveal(project.id));
  const items: MenuItem[] = [
    {
      label: t("project.reveal"),
      icon: FolderOpen,
      disabled: busy,
      onSelect: reveal,
    },
    ...openers.map((opener) => ({
      label: t("project.openWith", { editor: opener.label }),
      icon: FolderOpen,
      disabled: busy,
      onSelect: () =>
        void perform(() =>
          window.modera.projects.openWith(project.id, opener.id),
        ),
    })),
    {
      label: t("project.rename"),
      icon: Pencil,
      disabled: busy,
      separatorBefore: true,
      onSelect: () => {
        setName(project.name);
        setEditing(true);
      },
    },
    {
      label: t("project.remove"),
      icon: Trash2,
      disabled: busy || project.source === "builtin",
      danger: true,
      onSelect: () => setRemoving(true),
    },
  ];
  return (
    <div className="project-row-wrap">
      {editing ? (
        <div className={`project-row ${active ? "active" : ""}`}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (name.trim()) {
                void perform(() => projectApi.rename(project.id, name.trim()));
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
        </div>
      ) : (
        <Menu
          className={`project-row ${active ? "active" : ""}`}
          items={items}
          label={t("project.actions")}
          onOpenChange={setMenu}
        >
          <button
            className="project-select"

            aria-current={active ? "true" : undefined}
            disabled={busy}
            onClick={() =>
              onSelect
                ? onSelect(project.id)
                : void perform(() => projectApi.select(project.id))
            }
          >
            {active ? <FolderOpen size={15} /> : <Folder size={15} />}
            <span>{projectLabel(project, t)}</span>
          </button>
        </Menu>
      )}
      {removing && (
        <ProjectRemoveDialog
          name={project.name}
          close={() => setRemoving(false)}
          confirm={() => {
            setRemoving(false);
            void perform(() => projectApi.remove(project.id));
          }}
        />
      )}
    </div>
  );
}
