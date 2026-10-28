import React, { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button, Input, PopoverMorph, Textarea, Tooltip } from "@anypal/ui";
import { ArrowUp, SlidersHorizontal, Trash2, X } from "lucide-react";
import type { WebPreviewAnnotation } from "@anypal/contracts";
import type { messages } from "./messages";

/** Host-owned input anchored to a selection; remote documents receive no input bridge. */
export function AnnotationEditor({
  selection,
  viewport,
  text,
  cancel,
  exit,
  submit,
  previewStyle,
  remove,
  fail,
}: {
  selection: WebPreviewAnnotation;
  viewport: HTMLElement | null;
  text: ReturnType<typeof messages>;
  cancel(): void;
  exit(): void;
  submit(comment: string): Promise<void>;
  previewStyle(property: string, value: string): Promise<void>;
  remove?(): void;
  fail(error: unknown): void;
}) {
  const [comment, setComment] = useState(selection.comment ?? "");
  const [busy, setBusy] = useState(false);
  const [details, setDetails] = useState(false);
  const [values, setValues] = useState<Record<string, string>>(() => ({
    ...selection.styles,
    ...Object.fromEntries(
      (selection.styleChanges ?? []).map(({ property, value }) => [
        property,
        value,
      ]),
    ),
  }));
  const [invalid, setInvalid] = useState<Record<string, boolean>>({});
  const pendingStyles = useRef<Promise<void>>(Promise.resolve());
  const updateStyle = (property: string, value: string) => {
    setValues((current) => ({ ...current, [property]: value }));
    const valid = !!value.trim() && CSS.supports(property, value);
    setInvalid((current) => ({ ...current, [property]: !valid }));
    if (!valid) return;
    pendingStyles.current = pendingStyles.current
      .catch(() => {})
      .then(() => previewStyle(property, value));
    void pendingStyles.current.catch(fail);
  };
  const [armed, setArmed] = useState(false);
  const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const zh = text.extensions !== "Extensions";
  const [position, setPosition] = useState({ x: 0, y: 0 });
  useLayoutEffect(() => {
    if (!viewport) return;
    const locate = () => {
      const box = viewport.getBoundingClientRect();
      const scaleX = box.width / (selection.viewport?.width || box.width || 1);
      const scaleY =
        box.height / (selection.viewport?.height || box.height || 1);
      setPosition({
        x: Math.max(
          8,
          Math.min(
            box.width - 302,
            (selection.bounds.x + Math.min(selection.bounds.width, 80)) *
              scaleX,
          ),
        ),
        y: Math.max(
          8,
          Math.min(box.height - 170, selection.bounds.y * scaleY - 28),
        ),
      });
    };
    locate();
    const observer = new ResizeObserver(locate);
    observer.observe(viewport);
    window.addEventListener("resize", locate);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", locate);
    };
  }, [
    viewport,
    selection.bounds.x,
    selection.bounds.y,
    selection.viewport?.width,
    selection.viewport?.height,
  ]);
  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    field.style.height = "24px";
    field.style.height = `${Math.min(160, field.scrollHeight)}px`;
  }, [comment]);
  const dismiss = () => {
    if (busy) return;
    if (comment.trim() && !armed) {
      setArmed(true);
      input.current?.focus();
    } else cancel();
  };
  const save = async () => {
    if (!comment.trim() || busy || Object.values(invalid).some(Boolean)) return;
    setBusy(true);
    try {
      await pendingStyles.current;
      await submit(comment.trim());
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {viewport &&
        createPortal(
          <span
            ref={setAnchor}
            className="browser-annotation-anchor"
            style={{ left: position.x, top: position.y }}
          />,
          viewport,
        )}
      <PopoverMorph
        open={!!anchor}
        anchor={anchor}
        align="start"
        onOpenChange={(open) => {
          if (!open) dismiss();
        }}
        className={`browser-comment-editor${armed ? " browser-comment-armed" : ""}`}
      >
        <div className="browser-comment-input-row">
          <Tooltip content={zh ? "调整样式" : "Adjust styles"}>
            <Button
              variant="ghost"
              size="icon"
              aria-label={zh ? "调整样式" : "Adjust styles"}
              aria-expanded={details}
              disabled={
                selection.mode !== "element" ||
                !selection.selector ||
                !selection.styles
              }
              onClick={() => setDetails((value) => !value)}
            >
              <SlidersHorizontal size={15} />
            </Button>
          </Tooltip>
          <Textarea
            ref={input}
            hideLabel
            label={text.annotationComment}
            placeholder={zh ? "添加评论…" : "Add a comment…"}
            value={comment}
            onChange={(event) => {
              setComment(event.target.value);
              setArmed(false);
            }}
            rows={1}
            maxLength={12000}
            autoFocus
            disabled={busy}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                void save();
              }
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                exit();
              }
            }}
          />
          <Tooltip content={zh ? "保存批注" : "Save comment"}>
            <Button
              variant="primary"
              size="icon"
              className="browser-comment-submit"
              aria-label={zh ? "保存批注" : "Save comment"}
              disabled={
                busy || !comment.trim() || Object.values(invalid).some(Boolean)
              }
              onClick={() => void save()}
            >
              <ArrowUp size={16} />
            </Button>
          </Tooltip>
        </div>
        {details && selection.mode === "element" && (
          <div className="browser-comment-styles">
            {[
              [
                zh ? "文字" : "Typography",
                [
                  ["font-family", zh ? "字体" : "Font"],
                  ["font-size", zh ? "字号" : "Size"],
                  ["font-weight", zh ? "字重" : "Weight"],
                  ["line-height", zh ? "行高" : "Line height"],
                ],
              ],
              [
                zh ? "颜色" : "Colors",
                [
                  ["color", zh ? "文字颜色" : "Text"],
                  ["background-color", zh ? "背景" : "Background"],
                  ["opacity", zh ? "不透明度" : "Opacity"],
                ],
              ],
              [
                zh ? "边框" : "Border",
                [
                  ["border-radius", zh ? "圆角" : "Radius"],
                  ["border-color", zh ? "边框颜色" : "Color"],
                  ["border-width", zh ? "边框宽度" : "Width"],
                ],
              ],
              [
                zh ? "尺寸与间距" : "Size and spacing",
                [
                  ["width", zh ? "宽度" : "Width"],
                  ["height", zh ? "高度" : "Height"],
                  ["padding", zh ? "内边距" : "Padding"],
                  ["margin", zh ? "外边距" : "Margin"],
                  ["gap", zh ? "间隙" : "Gap"],
                ],
              ],
            ].map(([heading, fields]) => (
              <section key={heading as string}>
                <strong>{heading as string}</strong>
                {(fields as string[][]).map(([property, label]) => (
                  <Input
                    key={property}
                    label={label!}
                    value={values[property!] ?? ""}
                    error={
                      invalid[property!]
                        ? zh
                          ? "请输入有效的 CSS 值"
                          : "Enter a valid CSS value"
                        : undefined
                    }
                    onChange={(value) => updateStyle(property!, value)}
                    disabled={busy}
                  />
                ))}
              </section>
            ))}
          </div>
        )}
        {selection.commentId && (
          <div className="browser-comment-edit-actions">
            <Button
              variant="ghost"
              size="small"
              disabled={busy}
              onClick={cancel}
            >
              <X size={13} />
              {text.cancel}
            </Button>
            <Button
              variant="ghost"
              size="small"
              disabled={busy}
              onClick={remove}
            >
              <Trash2 size={13} />
              {text.remove}
            </Button>
          </div>
        )}
      </PopoverMorph>
    </>
  );
}
