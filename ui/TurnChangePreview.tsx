import React, { useEffect, useRef, useState, type ReactNode } from "react";
import { PopoverMorph } from "@pal/ui";
import type { PluginFrontendApi, PluginSurfaceSnapshot } from "@pal/contracts";
import { ReviewHoverPreview } from "./ReviewHoverPreview";
import { HighlightPool } from "./HighlightPool";
import { reviewTranslator } from "../src/i18n";

export function TurnChangePreview({
  api,
  snapshot,
  runId,
  path,
  children,
}: {
  api: PluginFrontendApi;
  snapshot: PluginSurfaceSnapshot;
  runId: string;
  path?: string;
  children: ReactNode;
}) {
  const t = reviewTranslator(snapshot.locale);
  const trigger = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<unknown>();
  const [failed, setFailed] = useState(false);
  const clear = () => clearTimeout(timer.current);
  const close = () => {
    clear();
    timer.current = setTimeout(() => setOpen(false), 180);
  };
  const show = () => {
    clear();
    if (path) timer.current = setTimeout(() => setOpen(true), 350);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    let alive = true;
    setData(undefined);
    setFailed(false);
    if (open && path) {
      void api.commands
        .execute("pal.git.review.preview", { runId, path })
        .then((value) => {
          if (alive) setData(value);
        })
        .catch(() => {
          if (alive) setFailed(true);
        });
    }
    return () => {
      alive = false;
    };
  }, [api, open, runId, path]);
  return (
    <div
      ref={trigger}
      className="turn-changes-preview-trigger"
      onMouseEnter={show}
      onMouseLeave={close}
      onFocus={show}
      onBlur={close}
      onClick={() => {
        clear();
        setOpen(false);
      }}
    >
      {children}
      {path && (
        <PopoverMorph
          open={open}
          onOpenChange={(value) => {
            clear();
            setOpen(value);
          }}
          anchor={trigger.current?.firstElementChild as HTMLElement | null}
          align="start"
          placement="above-start"
          className="turn-changes-preview-popover"
        >
          <div
            className="turn-changes-preview-content"
            role="region"
            aria-label={t("review.file.diff")}
            tabIndex={0}
            onMouseEnter={clear}
            onMouseLeave={close}
            onFocus={clear}
            onBlur={close}
            onClick={(event) => event.stopPropagation()}
          >
            {failed ? (
              <p role="status">{t("review.summary.previewFailed")}</p>
            ) : data ? (
              <HighlightPool>
                <ReviewHoverPreview
                  snapshot={{
                    ...snapshot,
                    view: { ...snapshot.view, data },
                  }}
                />
              </HighlightPool>
            ) : (
              <p role="status">{t("review.summary.loading")}</p>
            )}
          </div>
        </PopoverMorph>
      )}
    </div>
  );
}
