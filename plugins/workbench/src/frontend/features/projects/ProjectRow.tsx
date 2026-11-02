import { relocateProject } from "../../app/project-actions";
import { workbenchServices } from "../../services";
import { SidebarRowStatus } from "../../app/SidebarRowStatus";
import { conversationApi } from "../../app/conversation-api";
import { useEffect, useState, useRef } from "react";
import {
  Folder,
  Server,
  FolderOpen,
  Pencil,
  X,
  Settings,
  SquarePen,
  Archive,
  EyeOff,
  ListChecks,
} from "@anypal/ui/icons";
import { Menu, type MenuItem } from "@anypal/ui/menu";
import { useTranslation } from "react-i18next";
import type { ProjectSnapshot } from "@anypal/contracts";
import { ProjectPreview } from "./ProjectPreview";
import { ProjectRemoveDialog } from "./ProjectRemoveDialog";
import { projectApi } from "../../app/project-api";
import { projectLabel } from "./project-label";
import { unwrapHostResult } from "@anypal/contracts";
import { PROJECT_CHANGE_EVENT } from "../../app/project-events";
import { PROJECT_DIRECTORY_CHANGE_EVENT } from "../errors/operation-error-events";

export function ProjectRow({
  unread,
  project,
  active,
  busy,
  perform,
  onSelect,
  expanded,
  onNew,
  onManage,
  sectionItems = [],
}: {
  sectionItems?: MenuItem[];
  unread?: boolean;
  project: ProjectSnapshot["items"][number];
  active: boolean;
  busy: boolean;
  perform(action: () => Promise<void>, projectId?: string): Promise<void>;
  onSelect?: ((id: string) => void) | undefined;
  expanded?: boolean | undefined;
  onNew?: ((id: string) => void) | undefined;
  onManage?: ((action: "archive" | "hidden" | "select") => void) | undefined;
}): React.JSX.Element {
  const { t } = useTranslation("core");
  const host = useRef<HTMLDivElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const [preview, setPreview] = useState(false);
  const closePreview = () => {
    clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(() => setPreview(false), 140);
  };
  useEffect(() => () => clearTimeout(hoverTimer.current), []);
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
    void workbenchServices()
      .projects.openers(project.id)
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
    void perform(
      () => workbenchServices().projects.reveal(project.id),
      project.id,
    );
  const items: MenuItem[] = [
    ...(project.source === "local"
      ? [
          {
            label: t("project.relocate", { defaultValue: "重新选择文件夹" }),
            icon: FolderOpen,
            disabled: busy,
            onSelect: () =>
              void perform(async () => {
                if (await relocateProject(project.id)) {
                  window.dispatchEvent(
                    new CustomEvent(PROJECT_DIRECTORY_CHANGE_EVENT, {
                      detail: project.id,
                    }),
                  );
                  window.dispatchEvent(new Event(PROJECT_CHANGE_EVENT));
                }
              }, project.id),
          },
        ]
      : []),
    {
      label: t("project.rename"),
      icon: Settings,
      disabled: busy,
      onSelect: () => {
        setName(project.name);
        setEditing(true);
      },
    },
    {
      label: t("project.reveal"),
      separatorBefore: true,
      icon: FolderOpen,
      onSelect: reveal,
      disabled: busy || project.source === "ssh",
    },
    ...sectionItems,
    ...openers.map((opener) => ({
      label: t("project.openWith", { editor: opener.label }),
      icon: FolderOpen,
      disabled: busy,
      onSelect: () =>
        void perform(
          () => workbenchServices().projects.openWith(project.id, opener.id),
          project.id,
        ),
    })),
    {
      label: t("navigation.archiveProjectChats"),
      icon: Archive,
      disabled: busy,
      separatorBefore: true,
      onSelect: () => {
        void perform(async () => {
          const entries = await conversationApi.list(project.id);
          for (const entry of entries)
            if (!entry.archived && !entry.deletedAt)
              await conversationApi.update(entry.id, {
                archived: true,
              });
        });
      },
    },
    {
      label: t("project.remove"),
      icon: X,
      separatorBefore: true,
      disabled: busy || project.source === "builtin",
      danger: true,
      onSelect: () => setRemoving(true),
    },
  ];
  return (
    <div
      className="project-row-wrap"
      ref={host}
      onMouseEnter={() => {
        clearTimeout(hoverTimer.current);
        if (!editing && !menu)
          hoverTimer.current = setTimeout(() => setPreview(true), 450);
      }}
      onMouseLeave={closePreview}
    >
      {preview && !menu && !editing && host.current && (
        <ProjectPreview
          project={project}
          anchor={host.current}
          onClose={closePreview}
          onEnter={() => clearTimeout(hoverTimer.current)}
          onEdit={() => {
            setPreview(false);
            setName(project.name);
            setEditing(true);
          }}
        />
      )}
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
          onOpenChange={(open) => {
            setMenu(open);
            if (open) {
              clearTimeout(hoverTimer.current);
              setPreview(false);
            }
          }}
        >
          <button
            className="project-select"
            aria-current={active ? "true" : undefined}
            disabled={busy}
            aria-expanded={expanded}
            onClick={() =>
              onSelect
                ? onSelect(project.id)
                : void perform(() => projectApi.select(project.id))
            }
          >
            {(expanded ?? active) ? (
              project.source === "ssh" ? (
                <Server size={16} />
              ) : (
                <FolderOpen size={16} />
              )
            ) : project.source === "ssh" ? (
              <Server size={16} />
            ) : (
              <Folder size={16} />
            )}
            <span>{projectLabel(project, t)}</span>
          </button>
          {unread && (
            <SidebarRowStatus>
              <span className="sidebar-status-unread">
                <span
                  className="conversation-unread-dot project-unread-marker"
                  aria-label={t("conversations.unread")}
                />
              </span>
            </SidebarRowStatus>
          )}
          {onNew && (
            <button
              type="button"
              className="project-new"
              disabled={busy}
              aria-label={t("navigation.newInProject", {
                project: projectLabel(project, t),
              })}
              title={t("navigation.newInProject", {
                project: projectLabel(project, t),
              })}
              onClick={() => onNew(project.id)}
            >
              <SquarePen size={15} />
            </button>
          )}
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
