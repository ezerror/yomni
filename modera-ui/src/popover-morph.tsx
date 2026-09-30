"use client";
import { useUiMotion } from "./provider.js";
import { useEffect, useRef, type ReactNode } from "react";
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
}

/** A portal that grows from its trigger or a pointer position. */
export function PopoverMorph({ open, onOpenChange, anchor, children, className, align = "end" }: PopoverMorphProps) {
  const panel = useRef<HTMLDivElement>(null);
  const { reduced, duration, offset, intensity } = useUiMotion();
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => { if (!panel.current?.contains(event.target as Node) && !(anchor instanceof HTMLElement && anchor.contains(event.target as Node))) onOpenChange(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") onOpenChange(false); };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", escape);
    return () => { window.removeEventListener("pointerdown", close); window.removeEventListener("keydown", escape); };
  }, [anchor, onOpenChange, open]);
  if (typeof document === "undefined") return null;
  const bounds = anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : null;
  const pointer = anchor && !(anchor instanceof HTMLElement) ? anchor : null;
  const x = (align === "start" ? bounds?.left : bounds?.right) ?? pointer?.x ?? 0;
  const y = bounds ? bounds.bottom + 6 : pointer?.y ?? 0;
  const left = Math.max(8, Math.min(x, window.innerWidth - 260));
  const top = Math.max(8, Math.min(y, window.innerHeight - 320));
  const portalHost = anchor instanceof HTMLElement ? anchor.closest(".mu-scope") ?? document.body : document.querySelector(".mu-scope") ?? document.body;
  return createPortal(<AnimatePresence>{open && <motion.div ref={panel} className={`mu-popover-morph ${className ?? ""}`} style={{ left, top, transformOrigin: align === "start" ? "top left" : "top right" }} initial={reduced || intensity === 0 ? { opacity: 0 } : { opacity: 0, scale: 1 - offset(.06), clipPath: align === "start" ? "inset(0 92% 92% 0 round 12px)" : "inset(0 0 92% 92% round 12px)" }} animate={{ opacity: 1, scale: 1, clipPath: "inset(0 0 0 0 round 12px)", transitionEnd: { clipPath: "none" } }} exit={reduced || intensity === 0 ? { opacity: 0 } : { opacity: 0, scale: 1 - offset(.04), clipPath: align === "start" ? "inset(0 92% 92% 0 round 12px)" : "inset(0 0 92% 92% round 12px)" }} transition={{ duration: duration(.22), ease: [0.2, 0.8, 0.2, 1] }}>{children}</motion.div>}</AnimatePresence>, portalHost);
}
