"use client";
import { motion } from "motion/react";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useUiMotion } from "./provider.js";
const DisclosureVisibility = createContext(true);
export function useDisclosureVisibility() { return useContext(DisclosureVisibility); }

/** Keep tool inputs mounted across disclosure and presentation changes. */
export function AgentDisclosure({ open, id, children, className, unmountOnClose = false }: { open: boolean; id?: string; children: ReactNode; className?: string; unmountOnClose?: boolean }) {
  const { duration } = useUiMotion();
  const parentVisible = useDisclosureVisibility();
  const [visited, setVisited] = useState(open);
  useEffect(() => { if (open) setVisited(true); }, [open]);
  // Reasoning is read-only and can grow to hundreds of thousands of characters.
  // Keep tool forms alive by default, but do no hidden work for reasoning and
  // avoid animating the height of an entire long document.
  if (unmountOnClose) return <div id={id} className={className} hidden={!open}>{open && parentVisible && children}</div>;
  return <motion.div id={id} className={className} initial={false}
    animate={{ height: open ? "auto" : 0, opacity: open ? 1 : 0 }}
    transition={{ duration: duration(.3), ease: [.22, 1, .36, 1] }}
    inert={!open} aria-hidden={!open} style={{ overflow: "hidden" }}>
    {(open || visited) && <DisclosureVisibility.Provider value={parentVisible && open}>{children}</DisclosureVisibility.Provider>}
  </motion.div>;
}
