import { useRef, useState } from "react";
import { uiDescriptorSlotId, type Attachment } from "@yomni/contracts";
import { Button, PopoverMorph, Tooltip } from "@yomni/ui";
import { PierreFileIcon } from "@yomni/ui/files";
import { FileDiff, Pencil, Trash2 } from "@yomni/ui/icons";
import { usePanels } from "../panels/PanelProvider";
import { usePluginUi } from "./PluginUiProvider";
import "./code-review-annotations.css";

const labels = {
  en: {
    annotations: "code annotations",
    annotation: "code annotation",
    before: "Before",
    after: "After",
    edit: "Edit annotation",
    remove: "Remove annotation",
  },
  zh: {
    annotations: "条代码批注",
    annotation: "条代码批注",
    before: "修改前",
    after: "修改后",
    edit: "编辑批注",
    remove: "移除批注",
  },
};

export function CodeReviewAnnotations({
  files,
  locale,
  disabled,
  onRemove,
}: {
  files: readonly Attachment[];
  locale: string;
  disabled?: boolean | undefined;
  onRemove?: ((id: string) => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const { descriptors } = usePluginUi({ select: "binding" });
  const panels = usePanels();
  const annotations = files.filter((file) => file.codeReviewAnnotation);
  if (!annotations.length) return null;
  const zh = locale.startsWith("zh");
  const text = zh ? labels.zh : labels.en;
  return (
    <div className="code-review-attachments">
      <Button
        ref={anchor}
        size="small"
        variant="outline"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <FileDiff size={14} aria-hidden="true" />
        {annotations.length}
        {zh ? "" : " "}
        {annotations.length === 1 ? text.annotation : text.annotations}
      </Button>
      <PopoverMorph
        open={open}
        onOpenChange={setOpen}
        anchor={anchor.current}
        placement="above-start"
        className="code-review-attachments-popover"
      >
        {annotations.map((file) => {
          const {
            panelId,
            path,
            runId,
            id,
            side,
            startLine,
            endLine,
            comment,
          } = file.codeReviewAnnotation!;
          const panel = descriptors.find(
            (item) =>
              item.id === panelId &&
              uiDescriptorSlotId(item) === "yomni.app-conversations.panels",
          );
          const filenameStart =
            Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1;
          const filename = path.slice(filenameStart);
          const directory = path.slice(0, filenameStart);
          const lines =
            startLine === endLine ? `L${startLine}` : `L${startLine}–${endLine}`;
          const location = `${path} · ${text[side]} ${lines}`;
          const navigate = (edit: boolean) => {
            if (!panel) return;
            panels.open(
              panelId,
              panel.launcher?.title ?? path,
              JSON.stringify({
                runId,
                path,
                annotation: {
                  id,
                  side,
                  startLine,
                  endLine,
                  ...(edit ? { edit } : {}),
                },
              }),
            );
            setOpen(false);
          };
          return (
            <div key={file.id} className="code-review-attachment-row">
              <div className="code-review-attachment-content">
                <Tooltip content={location}>
                  <Button
                    size="small"
                    variant="ghost"
                    disabled={!panel}
                    onClick={() => navigate(false)}
                    aria-label={location}
                    className="code-review-attachment-location"
                  >
                    <PierreFileIcon path={path} />
                    <span className="code-review-attachment-file">
                      <strong>{filename}</strong>
                      {directory && <small>{directory}</small>}
                    </span>
                    <span className="code-review-attachment-lines">
                      <span>{text[side]}</span>
                      <span>{lines}</span>
                    </span>
                  </Button>
                </Tooltip>
                <p>{comment}</p>
              </div>
              {!!onRemove && (
                <div className="code-review-attachment-actions">
                  <Tooltip content={text.edit}>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={text.edit}
                      disabled={!panel || disabled}
                      onClick={() => navigate(true)}
                    >
                      <Pencil size={14} />
                    </Button>
                  </Tooltip>
                  <Tooltip content={text.remove}>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={text.remove}
                      disabled={disabled}
                      onClick={() => onRemove(file.id)}
                    >
                      <Trash2 size={14} />
                    </Button>
                  </Tooltip>
                </div>
              )}
            </div>
          );
        })}
      </PopoverMorph>
    </div>
  );
}
