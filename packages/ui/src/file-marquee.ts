import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";

/** Blank-space drag selection, with content coordinates and edge autoscroll. */
export function useFileMarquee(
  selected: ReadonlySet<string>,
  change: (ids: Set<string>) => void,
) {
  const latest = useRef({ selected, change });
  latest.current = { selected, change };
  const cleanup = useRef<(() => void) | undefined>(undefined);
  const suppressClick = useRef(false);
  const [box, setBox] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  }>();
  useEffect(() => () => cleanup.current?.(), []);
  const start = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (
      event.button !== 0 ||
      (event.target as Element).closest(
        "[data-file-id],.yomni-library-file-heading,button,input,a",
      )
    )
      return;
    const root = event.currentTarget;
    root.focus({ preventScroll: true });
    let scroll: HTMLElement | null = root;
    while (scroll && !/(auto|scroll)/.test(getComputedStyle(scroll).overflowY))
      scroll = scroll.parentElement;
    const scroller = scroll;
    const initial = root.getBoundingClientRect();
    const origin = {
      x: event.clientX - initial.left,
      y: event.clientY - initial.top,
    };
    const base =
      event.ctrlKey || event.metaKey || event.shiftKey
        ? new Set(selected)
        : new Set<string>();
    let x = event.clientX,
      y = event.clientY,
      active = false,
      frame = 0;
    const pointer = event.pointerId;
    const draw = () => {
      if (!active) return;
      const bounds = root.getBoundingClientRect();
      const endX = x - bounds.left,
        endY = y - bounds.top;
      const rect = {
        left: Math.min(origin.x, endX),
        top: Math.min(origin.y, endY),
        width: Math.abs(endX - origin.x),
        height: Math.abs(endY - origin.y),
      };
      setBox(rect);
      const next = new Set(base);
      for (const row of root.querySelectorAll<HTMLElement>("[data-file-id]")) {
        const r = row.getBoundingClientRect();
        if (
          r.right > bounds.left + rect.left &&
          r.left < bounds.left + rect.left + rect.width &&
          r.bottom > bounds.top + rect.top &&
          r.top < bounds.top + rect.top + rect.height
        )
          next.add(row.dataset.fileId!);
      }
      const current = latest.current.selected;
      if (
        next.size !== current.size ||
        [...next].some((id) => !current.has(id))
      )
        latest.current.change(next);
    };
    const tick = () => {
      if (active && scroller) {
        const r = scroller.getBoundingClientRect();
        const delta = y < r.top + 28 ? -10 : y > r.bottom - 28 ? 10 : 0;
        if (delta) {
          scroller.scrollTop += delta;
          draw();
        }
      }
      frame = requestAnimationFrame(tick);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      x = e.clientX;
      y = e.clientY;
      if (
        !active &&
        Math.hypot(x - initial.left - origin.x, y - initial.top - origin.y) >= 4
      ) {
        active = true;
        suppressClick.current = true;
        root.setPointerCapture(pointer);
        frame = requestAnimationFrame(tick);
      }
      if (active) {
        e.preventDefault();
        draw();
      }
    };
    const end = (e: PointerEvent) => {
      if (e.pointerId === pointer) stop();
    };
    const cancel = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        latest.current.change(base);
        stop();
      }
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      if (root.hasPointerCapture(pointer)) root.releasePointerCapture(pointer);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("keydown", cancel, true);
      window.removeEventListener("blur", stop);
      setBox(undefined);
      cleanup.current = undefined;
      // The click following pointerup must not clear the freshly selected range.
      setTimeout(() => {
        suppressClick.current = false;
      }, 0);
    };
    cleanup.current?.();
    cleanup.current = stop;
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("keydown", cancel, true);
    window.addEventListener("blur", stop);
  };
  return { box, start, suppressClick };
}
