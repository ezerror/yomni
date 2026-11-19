"use client";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import { useUiReducedMotion } from "./provider.js";

/** Resize the surface without scaling its text or keeping duplicate interactive views. */
export function PanelTransition({
  view,
  children,
}: {
  view: string;
  children: ReactNode;
}) {
  const content = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number>();
  const reduced = useUiReducedMotion();
  useLayoutEffect(() => {
    const element = content.current;
    if (!element) return;
    const measure = () => setHeight(element.getBoundingClientRect().height);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <motion.div
      className="yomni-panel-transition"
      animate={{ height: height ?? "auto" }}
      initial={false}
      transition={{ duration: reduced ? 0 : 0.18, ease: [0.2, 0.8, 0.2, 1] }}
    >
      <div ref={content}>
        <motion.div
          key={view}
          className="yomni-panel-transition-content"
          initial={reduced ? false : { opacity: 0.35, y: 2 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: reduced ? 0 : 0.12 }}
        >
          {children}
        </motion.div>
      </div>
    </motion.div>
  );
}
