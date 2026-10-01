"use client";
import { motion } from "motion/react";
import { useEffect, useState, type ReactNode } from "react";
import { useUiMotion } from "./provider.js";

/** Keep tool inputs mounted across disclosure and presentation changes. */
export function AgentDisclosure({ open, id, children, className }: { open: boolean; id?: string; children: ReactNode; className?: string }) {
  const { duration } = useUiMotion();
  const [visited, setVisited] = useState(open);
  useEffect(() => { if (open) setVisited(true); }, [open]);
  return <motion.div id={id} className={className} initial={false}
    animate={{ height: open ? "auto" : 0, opacity: open ? 1 : 0 }}
    transition={{ duration: duration(.22), ease: [.22, 1, .36, 1] }}
    inert={!open} aria-hidden={!open} style={{ overflow: "hidden" }}>
    {(open || visited) && children}
  </motion.div>;
}
