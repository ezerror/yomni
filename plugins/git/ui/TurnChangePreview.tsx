import React, { useEffect, useRef, useState, type ReactNode } from "react";
import { PopoverMorph } from "@yomni/ui";
import type { PluginFrontendApi, PluginSurfaceSnapshot } from "@yomni/contracts";
import { reviewTranslator } from "../src/i18n";

type Preview = React.ComponentType<{ api: PluginFrontendApi; snapshot: PluginSurfaceSnapshot }>;
export type PreviewLoader = () => Promise<Preview>;

export function TurnChangePreview({
  loadPanel,
  api,
  snapshot,
  runId,
  path,
  children,
  disabled = false,
}: {
  loadPanel: PreviewLoader;
  api: PluginFrontendApi;
  snapshot: PluginSurfaceSnapshot;
  runId: string;
  path?: string;
  children: ReactNode;
  disabled?: boolean;
}) {
  const t = reviewTranslator(snapshot.locale);
  const trigger = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [wanted, setOpen] = useState(false);
  const cached = useRef<{ key: string; value: Promise<unknown> } | undefined>(
    undefined,
  );
  const [data, setData] = useState<{ Preview: Preview; value: unknown }>();
  const [failed, setFailed] = useState(false);
  const clear = () => clearTimeout(timer.current);
  const close = () => {
    clear();
    timer.current = setTimeout(() => setOpen(false), 180);
  };
  const show = () => {
    clear();
    if (path && !disabled) timer.current = setTimeout(() => setOpen(true), 350);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  // React enter/leave synthesis can lose relatedTarget across the host's
  // ShadowRoot portals. Bind to the real trigger box, not display:contents.
  useEffect(() => {
    const element = trigger.current?.firstElementChild;
    if (!element) return;
    element.addEventListener("mouseenter", show);
    element.addEventListener("mouseleave", close);
    element.addEventListener("focusin", show);
    element.addEventListener("focusout", close);
    return () => {
      clear();
      element.removeEventListener("mouseenter", show);
      element.removeEventListener("mouseleave", close);
      element.removeEventListener("focusin", show);
      element.removeEventListener("focusout", close);
    };
  }, [path, disabled]);
  useEffect(() => {
    if (disabled) {
      clear();
      setOpen(false);
    }
  }, [disabled]);
  useEffect(() => {
    let alive = true;
    setData(undefined);
    setFailed(false);
    if (wanted && path && !disabled) {
      const key = JSON.stringify([runId, path]);
      if (cached.current?.key !== key) {
        const value = api.command.execute("yomni.git.review.preview", {
          runId,
          path,
        });
        cached.current = { key, value };
        void value.catch(() => {
          if (cached.current?.value === value) cached.current = undefined;
        });
      }
      void Promise.all([cached.current!.value, loadPanel()])
        .then(([value, Preview]) => {
          if (alive) setData({ value, Preview });
        })
        .catch(() => {
          if (alive) setFailed(true);
        });
    }
    return () => {
      alive = false;
    };
  }, [api, wanted, runId, path, disabled, loadPanel]);
  const open = wanted && !disabled && (!!data || failed);
  useEffect(() => {
    const element = popup.current;
    if (!open || !element) return;
    element.addEventListener("mouseenter", clear);
    element.addEventListener("mouseleave", close);
    element.addEventListener("focusin", clear);
    element.addEventListener("focusout", close);
    return () => {
      element.removeEventListener("mouseenter", clear);
      element.removeEventListener("mouseleave", close);
      element.removeEventListener("focusin", clear);
      element.removeEventListener("focusout", close);
    };
  }, [open]);
  return (
    <div
      ref={trigger}
      className="turn-changes-preview-trigger"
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
            ref={popup}
            className="turn-changes-preview-content"
            role="region"
            aria-label={t("review.file.diff")}
            tabIndex={0}
            onClick={(event) => event.stopPropagation()}
          >
            {failed ? (
              <p role="status">{t("review.summary.previewFailed")}</p>
            ) : data ? (
              <data.Preview
                api={api}
                snapshot={{
                  ...snapshot,
                  view: { ...snapshot.view, data: data.value },
                }}
              />
            ) : (
              <p role="status">{t("review.summary.loading")}</p>
            )}
          </div>
        </PopoverMorph>
      )}
    </div>
  );
}
