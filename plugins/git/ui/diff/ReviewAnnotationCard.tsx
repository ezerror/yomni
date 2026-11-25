import React, { useEffect, useRef, useState } from "react";
import { Button, Textarea, Tooltip } from "@yomni/ui";
import { MessageSquare, Pencil, Trash2 } from "@yomni/ui/icons";
import type { Translate } from "../../src/i18n";
import type { AnnotationSelection } from "../../src/review-annotations";

export function ReviewAnnotationCard({
  t,
  selection,
  comment,
  focus,
  edit,
  save,
  cancel,
  remove,
}: {
  t: Translate;
  selection: AnnotationSelection;
  comment: string;
  focus?: boolean | undefined;
  edit?: (() => void) | undefined;
  save?: ((comment: string) => Promise<unknown>) | undefined;
  cancel?: (() => void) | undefined;
  remove?: (() => Promise<unknown>) | undefined;
}) {
  const [value, setValue] = useState(comment);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focus) return;
    const frame = requestAnimationFrame(() =>
      card.current?.scrollIntoView({ block: "center", inline: "nearest" }),
    );
    return () => cancelAnimationFrame(frame);
  }, [focus]);
  if (!comment && !save) return <div ref={card} />;
  const { side, startLine, endLine } = selection;
  const lines = startLine === endLine ? `${startLine}` : `${startLine}–${endLine}`;
  const location = t(`review.annotation.${side}`).replace("$", lines);
  const perform = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      await action();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className="review-annotation-card"
      ref={card}
      data-review-annotation=""
    >
      <header className="review-annotation-location">
        <MessageSquare size={14} aria-hidden="true" />
        <span>{location}</span>
      </header>
      {save ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (value.trim()) void perform(() => save(value.trim()));
          }}
        >
          <Textarea
            autoFocus
            rows={3}
            value={value}
            maxLength={4000}
            disabled={busy}
            label={t("review.annotation.feedback")}
            hideLabel
            placeholder={t("review.annotation.feedback")}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                if (!busy) cancel?.();
              }
              if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
                event.preventDefault();
                if (value.trim()) void perform(() => save(value.trim()));
              }
            }}
          />
          <div className="review-annotation-actions">
            <Button
              type="button"
              variant="ghost"
              size="small"
              disabled={busy}
              onClick={cancel}
            >
              {t("review.annotation.cancel")}
            </Button>
            <Button type="submit" size="small" disabled={busy || !value.trim()}>
              {t("review.annotation.save")}
            </Button>
          </div>
        </form>
      ) : (
        <div className="review-annotation-saved">
          <p>{comment}</p>
          {!!edit && (
            <Tooltip content={t("review.annotation.edit")}>
              <Button
                size="icon"
                variant="ghost"
                aria-label={t("review.annotation.edit")}
                disabled={busy}
                onClick={edit}
              >
                <Pencil size={14} />
              </Button>
            </Tooltip>
          )}
          {!!remove && (
            <Tooltip content={t("review.annotation.remove")}>
              <Button
                size="icon"
                variant="ghost"
                aria-label={t("review.annotation.remove")}
                disabled={busy}
                onClick={() => void perform(remove)}
              >
                <Trash2 size={14} />
              </Button>
            </Tooltip>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="review-annotation-error">
          {t("review.annotation.failed")}
        </p>
      )}
    </div>
  );
}
