"use client";
import { useUiMotion } from "./provider.js";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";

export interface PopoverMorphProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchor: HTMLElement | { x: number; y: number } | null;
  children: ReactNode;
  className?: string;
  /** Align the popup's start edge with the trigger instead of opening beside it. */
  align?: "start" | "end";
  /** Position relative to the trigger using the measured popup size. */
  placement?: "above-start" | "above-center" | "above-end" | "right-end";
  /** Recalculate after an anchor moves without changing size. */
  repositionKey?: unknown;
}

/** A portal that grows from its trigger or a pointer position. */
export function PopoverMorph({
  open,
  onOpenChange,
  anchor,
  children,
  className,
  align = "end",
  placement,
  repositionKey,
}: PopoverMorphProps) {
  const panel = useRef<HTMLDivElement>(null);
  // Stay in the same theme/ShadowRoot, but escape paint containment and clipping.
  // A fixed descendant of a contained dock otherwise receives its viewport offset twice.
  useLayoutEffect(() => {
    const element = panel.current;
    if (open && element && !element.matches(":popover-open"))
      element.showPopover();
  }, [open]);
  const [measured, setMeasured] = useState<{
    left: number;
    top: number;
  } | null>(null);
  useLayoutEffect(() => {
    if (
      !open ||
      !placement ||
      !(anchor instanceof HTMLElement) ||
      !panel.current
    )
      return;
    const popup = panel.current;
    const position = () => {
      const bounds = anchor.getBoundingClientRect();
      const rightSide = placement === "right-end";
      const preferredLeft = rightSide
        ? bounds.right + 6 + popup.offsetWidth <= window.innerWidth - 8
          ? bounds.right + 6
          : bounds.left - popup.offsetWidth - 6
        : placement === "above-end"
          ? bounds.right - popup.offsetWidth
          : placement === "above-center"
            ? bounds.left + bounds.width / 2 - popup.offsetWidth / 2
            : bounds.left;
      const left = Math.max(
        8,
        Math.min(preferredLeft, window.innerWidth - popup.offsetWidth - 8),
      );
      const preferred = rightSide
        ? bounds.bottom - popup.offsetHeight
        : bounds.top - popup.offsetHeight - 6;
      const top = Math.max(
        8,
        Math.min(
          rightSide || preferred >= 8 ? preferred : bounds.bottom + 6,
          window.innerHeight - popup.offsetHeight - 8,
        ),
      );
      setMeasured((previous) =>
        previous?.left === left && previous.top === top
          ? previous
          : { left, top },
      );
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(popup);
    observer.observe(anchor);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [open, anchor, placement, repositionKey]);
  const { reduced, duration, offset, intensity } = useUiMotion();
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      const path = event.composedPath();
      if (
        !path.includes(panel.current as EventTarget) &&
        !(anchor instanceof HTMLElement && path.includes(anchor)) &&
        !panel.current?.contains(event.target as Node) &&
        !(
          anchor instanceof HTMLElement && anchor.contains(event.target as Node)
        )
      )
        onOpenChange(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onOpenChange(false);
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", escape);
    };
  }, [anchor, onOpenChange, open]);
  if (typeof document === "undefined") return null;
  const bounds =
    anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : null;
  const pointer = anchor && !(anchor instanceof HTMLElement) ? anchor : null;
  const x =
    (align === "start" ? bounds?.left : bounds?.right) ?? pointer?.x ?? 0;
  const y = bounds ? bounds.bottom + 6 : (pointer?.y ?? 0);
  const left = placement
    ? (measured?.left ?? bounds?.left ?? 8)
    : Math.max(8, Math.min(x, window.innerWidth - 260));
  const top = placement
    ? (measured?.top ?? bounds?.top ?? 8)
    : Math.max(8, Math.min(y, window.innerHeight - 320));
  const portalHost =
    anchor instanceof HTMLElement
      ? (anchor.closest('[role="dialog"], [role="alertdialog"]') ??
        anchor.closest(".mu-scope") ??
        document.body)
      : (document.querySelector(".mu-scope") ?? document.body);
  const opensLeft =
    placement === "right-end" &&
    measured != null &&
    bounds != null &&
    measured.left < bounds.left;
  const collapsedClip =
    placement === "right-end"
      ? opensLeft
        ? "inset(92% 0 0 92% round 12px)"
        : "inset(92% 92% 0 0 round 12px)"
      : placement
        ? placement === "above-end"
          ? "inset(92% 0 0 92% round 12px)"
          : "inset(92% 92% 0 0 round 12px)"
        : align === "start"
          ? "inset(0 92% 92% 0 round 12px)"
          : "inset(0 0 92% 92% round 12px)";
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          ref={panel}
          popover="manual"
          className={`mu-popover-morph ${className ?? ""}`}
          style={{
            left,
            top,
            transformOrigin:
              placement === "right-end"
                ? opensLeft
                  ? "bottom right"
                  : "bottom left"
                : placement
                  ? placement === "above-end"
                    ? "bottom right"
                    : "bottom left"
                  : align === "start"
                    ? "top left"
                    : "top right",
          }}
          initial={
            reduced || intensity === 0
              ? { opacity: 0 }
              : {
                  opacity: 0,
                  scale: 1 - offset(0.06),
                  clipPath: collapsedClip,
                }
          }
          animate={{
            opacity: 1,
            scale: 1,
            clipPath: "inset(0 0 0 0 round 12px)",
            transitionEnd: { clipPath: "none" },
          }}
          exit={
            reduced || intensity === 0
              ? { opacity: 0 }
              : {
                  opacity: 0,
                  scale: 1 - offset(0.04),
                  clipPath: collapsedClip,
                }
          }
          transition={{ duration: duration(0.22), ease: [0.2, 0.8, 0.2, 1] }}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>,
    portalHost,
  );
}
