"use client";
import { useUi, useUiMotion } from "./provider.js";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { PopoverModalContext } from "./overlay-context.js";

export interface PopoverMorphProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchor: HTMLElement | { x: number; y: number } | null;
  children: ReactNode;
  className?: string;
  /** Auto tries the trigger's start edge before its end edge. */
  align?: "start" | "end" | "auto";
  /** Keep the popup inside this horizontal area when it fits. */
  horizontalBoundary?: HTMLElement | undefined;
  /** Position relative to the trigger using the measured popup size. */
  placement?: "above-start" | "above-center" | "above-end" | "right-end";
  /** Recalculate after an anchor moves without changing size. */
  repositionKey?: unknown;
  /** Other plugin-owned portals that belong to this popup's interaction tree. */
  interactionBoundary?: HTMLElement | undefined;
  /** Interaction from descendants rendered through separate portals. */
  ownsInteraction?: ((event: Event) => boolean) | undefined;
}

/** A portal that grows from its trigger or a pointer position. */
export function PopoverMorph({
  open,
  onOpenChange,
  anchor,
  children,
  className,
  align = "end",
  horizontalBoundary,
  placement,
  repositionKey,
  interactionBoundary,
  ownsInteraction,
}: PopoverMorphProps) {
  const { portal } = useUi();
  const panel = useRef<HTMLDivElement>(null);
  const openModals = useRef(0);
  const registerModal = useCallback(() => {
    openModals.current += 1;
    return () => {
      openModals.current -= 1;
    };
  }, []);
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      panel.current = node;
      setElement(node);
      // AnimatePresence can mount after the parent's layout effect.
      if (open && node && !node.matches(":popover-open")) node.showPopover();
    },
    [open],
  );
  const [measured, setMeasured] = useState<{
    left: number;
    top: number;
  } | null>(null);
  useLayoutEffect(() => {
    if (!open || !anchor || !element) return;
    const popup = element;
    const position = () => {
      if (!(anchor instanceof HTMLElement)) {
        const left = Math.max(
          8,
          Math.min(anchor.x, window.innerWidth - popup.offsetWidth - 8),
        );
        const top = Math.max(
          8,
          anchor.y + popup.offsetHeight <= window.innerHeight - 8
            ? anchor.y
            : Math.min(anchor.y, window.innerHeight - 8) - popup.offsetHeight,
        );
        setMeasured((previous) =>
          previous?.left === left && previous.top === top
            ? previous
            : { left, top },
        );
        return;
      }
      const bounds = anchor.getBoundingClientRect();
      const boundary = horizontalBoundary?.getBoundingClientRect();
      const fits = boundary && boundary.width >= popup.offsetWidth + 16;
      const leftEdge = fits ? Math.max(8, boundary.left + 8) : 8;
      const rightEdge = fits
        ? Math.min(window.innerWidth - 8, boundary.right - 8)
        : window.innerWidth - 8;
      const rightSide = placement === "right-end";
      const preferredLeft = rightSide
        ? bounds.right + 6 + popup.offsetWidth <= window.innerWidth - 8
          ? bounds.right + 6
          : bounds.left - popup.offsetWidth - 6
        : placement === "above-end" ||
            (!placement &&
              (align === "end" ||
                (align === "auto" &&
                  bounds.left + popup.offsetWidth > rightEdge)))
          ? bounds.right - popup.offsetWidth
          : placement === "above-center"
            ? bounds.left + bounds.width / 2 - popup.offsetWidth / 2
            : bounds.left;
      const left = Math.max(
        leftEdge,
        Math.min(preferredLeft, rightEdge - popup.offsetWidth),
      );
      const preferred = rightSide
        ? bounds.bottom - popup.offsetHeight
        : !placement
          ? bounds.bottom + 6
          : bounds.top - popup.offsetHeight - 6;
      const top = Math.max(
        8,
        Math.min(
          !placement && preferred + popup.offsetHeight > window.innerHeight - 8
            ? bounds.top - popup.offsetHeight - 6
            : rightSide || preferred >= 8
              ? preferred
              : bounds.bottom + 6,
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
    if (anchor instanceof HTMLElement) observer.observe(anchor);
    if (horizontalBoundary) observer.observe(horizontalBoundary);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [
    open,
    anchor,
    placement,
    align,
    horizontalBoundary,
    repositionKey,
    element,
  ]);
  const { reduced, duration, offset, intensity } = useUiMotion();
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (openModals.current) return;
      const path = event.composedPath();
      if (
        !ownsInteraction?.(event) &&
        !(interactionBoundary && path.includes(interactionBoundary)) &&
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
      if (
        openModals.current ||
        event.defaultPrevented ||
        ownsInteraction?.(event) ||
        interactionBoundary?.querySelector(
          '[role="dialog"], [role="alertdialog"], [role="menu"]',
        )
      )
        return;
      if (event.key === "Escape") onOpenChange(false);
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", escape);
    };
  }, [anchor, onOpenChange, open, interactionBoundary, ownsInteraction]);
  if (typeof document === "undefined") return null;
  // A closed popup only needs its portal host so any exit animation can finish.
  // Reading its trigger's geometry here would force layout on unrelated updates.
  const bounds =
    open && anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : null;
  const pointer = anchor && !(anchor instanceof HTMLElement) ? anchor : null;
  const startsAtAnchor =
    align !== "end" &&
    (align === "start" ||
      !bounds ||
      !measured ||
      measured.left >= bounds.left - 1);
  const x = (startsAtAnchor ? bounds?.left : bounds?.right) ?? pointer?.x ?? 0;
  const y = bounds ? bounds.bottom + 6 : (pointer?.y ?? 0);
  const left = measured
    ? (measured?.left ?? bounds?.left ?? 8)
    : Math.max(8, Math.min(x, window.innerWidth - 260));
  const top = measured
    ? (measured?.top ?? bounds?.top ?? 8)
    : Math.max(8, Math.min(y, window.innerHeight - 320));
  const portalHost =
    anchor instanceof HTMLElement
      ? (portal ??
        anchor.closest('[role="dialog"], [role="alertdialog"]') ??
        anchor.closest(".yomni-scope") ??
        document.body)
      : (portal ?? document.querySelector(".yomni-scope") ?? document.body);
  const opensLeft =
    placement === "right-end" &&
    measured != null &&
    bounds != null &&
    measured.left < bounds.left;
  const collapsedClip =
    placement === "right-end"
      ? opensLeft
        ? "inset(92% 0% 0% 92% round 12px)"
        : "inset(92% 92% 0% 0% round 12px)"
      : placement
        ? placement === "above-end"
          ? "inset(92% 0% 0% 92% round 12px)"
          : "inset(92% 92% 0% 0% round 12px)"
        : startsAtAnchor
          ? "inset(0% 92% 92% 0% round 12px)"
          : "inset(0% 0% 92% 92% round 12px)";
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          ref={attach}
          popover="manual"
          className={`yomni-popover-morph ${className ?? ""}`}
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
                  : startsAtAnchor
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
            clipPath: "inset(0% 0% 0% 0% round 12px)",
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
          <PopoverModalContext.Provider value={element ? registerModal : null}>
            {children}
          </PopoverModalContext.Provider>
        </motion.div>
      )}
    </AnimatePresence>,
    portalHost,
  );
}
