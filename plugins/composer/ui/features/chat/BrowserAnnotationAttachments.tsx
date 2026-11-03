import { useComposerServices } from "../../services";
import { useEffect, useRef, useState } from "react";
import { useApplicationPlatform } from "@anypal/plugin-sdk/application-react-context";
import { domainProjectId } from "../../app/project-scope";
import { Button } from "@anypal/ui/primitives";
import { PopoverMorph } from "@anypal/ui/popover-morph";
import { Tooltip } from "@anypal/ui/tooltip";
import { MessageSquare, Pencil, Trash2 } from "@anypal/ui/icons";
import type { Attachment } from "@anypal/contracts";
import { AttachmentThumbnail } from "@anypal/ui-runtime";
import "./browser-annotation-attachments.css";

/** Browser feedback stays attached to the draft without becoming editable prompt text. */
export function BrowserAnnotationAttachments({
  files,
  projectId,
  sessionId,
  disabled,
  zh,
  onError,
}: {
  files: readonly Attachment[];
  projectId: string;
  sessionId?: string | undefined;
  disabled: boolean;
  zh: boolean;
  onError?: ((message: string) => void) | undefined;
}) {
  const platform = useApplicationPlatform();
  const { services, scopedComposer, scopedPlugins, observePluginChanges } = useComposerServices();
  const annotations = files.filter((file) => file.browserAnnotation);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const keepOpen = () => {
    clearTimeout(closeTimer.current);
    setOpen(true);
  };
  const closeSoon = () => {
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setOpen(false), 180);
  };
  useEffect(() => {
    setOpen(false);
    return () => clearTimeout(closeTimer.current);
  }, [projectId, sessionId]);
  async function act(file: Attachment, action: "edit" | "remove") {
    const annotation = file.browserAnnotation;
    if (!annotation || busy || disabled) return;
    setBusy(true);
    try {
      const scope = {
        ...(domainProjectId(projectId)
          ? { projectId: domainProjectId(projectId)! }
          : {}),
        ...(sessionId ? { sessionId } : {}),
      };
      if (action === "remove") {
        await services
          .browserAnnotations.withScope(scope)
          .remove({ instanceId: annotation.pageId, id: annotation.id });
        return;
      }
      const accepted = await platform.ui.browserAnnotationAction({
        ...(domainProjectId(projectId)
          ? { projectId: domainProjectId(projectId)! }
          : {}),
        ...(sessionId ? { sessionId } : {}),
        pageId: annotation.pageId,
        commentId: annotation.id,
        action,
      });
      if (!accepted)
        throw new Error(
          zh
            ? "批注所在网页已关闭，请重新打开网页后操作。"
            : "Open the source page to change this annotation.",
        );
      if (action === "edit") setOpen(false);
      // Composer delivers the draft update to the source conversation.
    } catch (cause) {
      onError?.(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }
  if (!annotations.length) return null;
  return (
    <>
      <Tooltip content={zh ? "查看网页批注" : "View browser annotations"}>
        <Button
          ref={trigger}
          variant="outline"
          size="small"
          className="browser-annotation-pill"
          aria-expanded={open}
          onPointerEnter={keepOpen}
          onPointerLeave={closeSoon}
          onFocus={keepOpen}
          onClick={() => {
            clearTimeout(closeTimer.current);
            setOpen(true);
          }}
        >
          <MessageSquare size={14} aria-hidden="true" />
          {zh
            ? `${annotations.length} 条批注`
            : `${annotations.length} annotation${annotations.length === 1 ? "" : "s"}`}
        </Button>
      </Tooltip>
      <PopoverMorph
        open={open}
        onOpenChange={setOpen}
        anchor={trigger.current}
        placement="above-start"
        className="browser-annotation-popover"
      >
        <div onPointerEnter={keepOpen} onPointerLeave={closeSoon}>
          <div className="browser-annotation-heading">
            {zh ? "网页批注" : "Browser annotations"}
          </div>
          <div className="browser-annotation-rows">
            {annotations.map((file) => {
              const annotation = file.browserAnnotation!;
              const target =
                annotation.mode === "region"
                  ? zh
                    ? "区域"
                    : "Region"
                  : annotation.selector?.split(/\s+|>/).at(-1) ||
                    (zh ? "元素" : "Element");
              return (
                <div key={annotation.id} className="browser-annotation-row">
                  <span className="browser-annotation-number">
                    {annotation.number}
                  </span>
                  <div className="browser-annotation-copy">
                    <div className="browser-annotation-target">
                      <code>{target}</code>
                      <span className="browser-annotation-thumbnail">
                        <AttachmentThumbnail file={file} />
                      </span>
                    </div>
                    <p>{annotation.comment}</p>
                  </div>
                  <div className="browser-annotation-actions">
                    <Tooltip content={zh ? "编辑批注" : "Edit annotation"}>
                      <Button
                        variant="ghost"
                        size="icon"
                        disabled={disabled || busy}
                        aria-label={zh ? "编辑批注" : "Edit annotation"}
                        onClick={() => void act(file, "edit")}
                      >
                        <Pencil size={14} />
                      </Button>
                    </Tooltip>
                    <Tooltip content={zh ? "删除批注" : "Remove annotation"}>
                      <Button
                        variant="ghost"
                        size="icon"
                        disabled={disabled || busy}
                        aria-label={zh ? "删除批注" : "Remove annotation"}
                        onClick={() => void act(file, "remove")}
                      >
                        <Trash2 size={14} />
                      </Button>
                    </Tooltip>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </PopoverMorph>
    </>
  );
}
