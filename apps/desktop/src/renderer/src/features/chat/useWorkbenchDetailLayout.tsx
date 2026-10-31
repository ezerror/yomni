import { useEffect, useRef, useState } from "react";
import { PanelResizeHandle } from "@anypal/ui/panel-dock";
import {
  clampDetailWidth,
  DEFAULT_DETAIL_WIDTH,
  detailBounds,
  readDetailWidth,
  saveDetailWidth,
} from "./workbench-detail-layout";

/** Presentation only: the host keeps native messages and the existing composer. */
export function useWorkbenchDetailLayout(
  key: string | undefined,
  zh: boolean,
  onFailure: (message: string) => void,
) {
  const ref = useRef<HTMLElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [preference, setPreference] = useState(() =>
    key ? readDetailWidth(key) : DEFAULT_DETAIL_WIDTH,
  );
  const [resizing, setResizing] = useState(false);
  const drag = useRef<
    | { pointerId: number; key: string; initial: number; width: number }
    | undefined
  >(undefined);
  useEffect(() => {
    setPreference(key ? readDetailWidth(key) : DEFAULT_DETAIL_WIDTH);
    drag.current = undefined;
    setResizing(false);
  }, [key]);
  useEffect(() => {
    if (!key || !ref.current) return;
    const element = ref.current;
    const update = () =>
      setContainerWidth(element.getBoundingClientRect().width);
    const observer = new ResizeObserver(update);
    observer.observe(element);
    update();
    return () => observer.disconnect();
  }, [key]);
  const bounds = detailBounds(containerWidth),
    width = clampDetailWidth(preference, containerWidth);
  const commit = (value: number) => {
    if (!key || bounds.narrow) return;
    setPreference(value);
    try {
      saveDetailWidth(key, value);
    } catch (cause) {
      onFailure(String(cause));
    }
  };
  // Hiding an Electron child view may release capture; window listeners finish the drag.
  useEffect(() => {
    if (!resizing) return;
    const move = (event: PointerEvent) => {
      const active = drag.current;
      if (
        !active ||
        active.key !== key ||
        active.pointerId !== event.pointerId ||
        !ref.current
      )
        return;
      const rect = ref.current.getBoundingClientRect();
      active.width = clampDetailWidth(
        rect.right - 12 - event.clientX,
        rect.width,
      );
      setPreference(active.width);
    };
    const finish = (event: PointerEvent) => {
      const active = drag.current;
      if (!active || active.pointerId !== event.pointerId) return;
      drag.current = undefined;
      setResizing(false);
      if (active.key === key) {
        if (event.type === "pointercancel") setPreference(active.initial);
        else commit(active.width);
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
    };
  }, [resizing, key, bounds.narrow]);
  const resizeHandle =
    key && !bounds.narrow ? (
      <PanelResizeHandle
        className="native-detail-resize"
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label={zh ? "调整会话详情宽度" : "Resize conversation details"}
        aria-valuemin={Math.round(bounds.minimum)}
        aria-valuemax={Math.round(bounds.maximum)}
        aria-valuenow={Math.round(width)}
        title={zh ? "调整会话详情宽度" : "Resize conversation details"}
        onPointerDown={(event) => {
          if (event.button !== 0 || !event.isPrimary || !ref.current) return;
          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = {
            pointerId: event.pointerId,
            key,
            initial: preference,
            width,
          };
          setResizing(true);
        }}
        onPointerMove={(event) => {
          const active = drag.current;
          if (
            !active ||
            active.key !== key ||
            active.pointerId !== event.pointerId ||
            !ref.current
          )
            return;
          const rect = ref.current.getBoundingClientRect();
          active.width = clampDetailWidth(
            rect.right - 12 - event.clientX,
            rect.width,
          );
          setPreference(active.width);
        }}
        onPointerUp={(event) => {
          const active = drag.current;
          if (!active || active.pointerId !== event.pointerId) return;
          drag.current = undefined;
          setResizing(false);
          if (event.currentTarget.hasPointerCapture(event.pointerId))
            event.currentTarget.releasePointerCapture(event.pointerId);
          if (active.key === key) commit(active.width);
        }}
        onPointerCancel={() => {
          const active = drag.current;
          if (active?.key === key) setPreference(active.initial);
          drag.current = undefined;
          setResizing(false);
        }}
        onDoubleClick={() =>
          commit(clampDetailWidth(DEFAULT_DETAIL_WIDTH, containerWidth))
        }
        onKeyDown={(event) => {
          let next: number;
          if (event.key === "ArrowLeft")
            next = width + (event.shiftKey ? 40 : 16);
          else if (event.key === "ArrowRight")
            next = width - (event.shiftKey ? 40 : 16);
          else if (event.key === "Home") next = bounds.minimum;
          else if (event.key === "End") next = bounds.maximum;
          else if (event.key === "Escape" && drag.current) {
            setPreference(drag.current.initial);
            drag.current = undefined;
            setResizing(false);
            event.preventDefault();
            return;
          } else return;
          event.preventDefault();
          commit(clampDetailWidth(next, containerWidth));
        }}
      />
    ) : null;
  return { ref, resizeHandle, width, narrow: bounds.narrow, resizing };
}
