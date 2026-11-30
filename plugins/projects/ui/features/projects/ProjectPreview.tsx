import { AppearanceIcon } from "@yomni/ui/icon-appearance";
import { Button } from "@yomni/ui/primitives";
import { Tooltip } from "@yomni/ui/tooltip";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { reportOperationError } from "../errors/operation-error-events";
import { useEffect, useRef, useState } from "react";
import {
  Folder,
  Server,
  MessageCircle,
  Settings,
  ArrowUpRight,
} from "@yomni/ui/icons";
import { PopoverMorph } from "@yomni/ui/popover-morph";
import { type ProjectSnapshot } from "@yomni/contracts";
import { useTranslation } from "react-i18next";
import { useProjectDialogText } from "./project-dialog-text";

export function ProjectPreview({
  project,
  anchor,
  onClose,
  onEdit,
  onEnter,
}: {
  project: ProjectSnapshot["items"][number];
  anchor: HTMLElement;
  onClose: () => void;
  onEnter: () => void;
  onEdit: () => void;
}): React.JSX.Element {
  const services = useApplicationServices();

  const { i18n } = useTranslation("core");
  const text = useProjectDialogText();
  const [count, setCount] = useState<number>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let alive = true;
    void services.conversations
      .list(project.id)
      .then((items) => {
        if (alive)
          setCount(
            items.filter(
              (item) => !item.hidden && !item.archived && !item.deletedAt,
            ).length,
          );
      })
      .catch(() => {
        if (alive) setError(true);
      });
    return () => {
      alive = false;
    };
  }, [project.id]);
  const displayPath =
    project.source === "ssh"
      ? decodeURIComponent(new URL(project.path).pathname)
      : project.path;
  return (
    <PopoverMorph
      className="project-preview-popover"
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      anchor={{
        x: anchor.getBoundingClientRect().right + 8,
        y: anchor.getBoundingClientRect().top,
      }}
    >
      <div
        className="project-preview"
        onMouseEnter={onEnter}
        onMouseLeave={onClose}
      >
        <div className="project-preview-title">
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
          <strong>{project.name}</strong>
        </div>
        <div className="project-preview-count">
          <MessageCircle size={15} />
          {error
            ? i18n.language.startsWith("zh")
              ? "未能加载对话数"
              : "Unable to load count"
            : count === undefined
              ? ""
              : i18n.language.startsWith("zh")
                ? count + " 个对话"
                : count + " chats"}
        </div>
        <Tooltip content={displayPath}>
          <Button
            variant="quiet"
            className="project-preview-path"
            disabled={project.source === "ssh"}
            onClick={() => {
              if (project.source !== "ssh")
                void services.projects
                  .reveal(project.id)
                  .catch((cause) => reportOperationError(cause, project.id));
            }}
          >
            <Folder size={15} />
            <span>{displayPath}</span>
            {project.source !== "ssh" && <ArrowUpRight size={14} />}
          </Button>
        </Tooltip>
        <Button variant="quiet" onClick={onEdit}>
          <Settings size={15} />
          {text("settings")}
        </Button>
      </div>
    </PopoverMorph>
  );
}
