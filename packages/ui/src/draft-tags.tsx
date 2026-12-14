"use client";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ChevronDown, X } from "lucide-react";
import type { ReactNode } from "react";
import { Button, IconButton } from "./primitives.js";
import { Tooltip } from "./tooltip.js";

export interface DraftTag {
  id: string;
  icon: ReactNode;
  label: string;
  detail?: string | undefined;
  status?: string | undefined;
  edit?: (() => void) | undefined;
  remove: () => void;
  removeLabel: string;
}

/** Keep the text editor mounted and preserve its caret while references change. */
export function DraftTags({
  items,
  disabled,
}: {
  items: readonly DraftTag[];
  disabled?: boolean;
}) {
  const reduce = useReducedMotion();
  return (
    <div className="yomni-draft-tags">
      <AnimatePresence>
        {items.map(
          ({ id, icon, label, detail, status, edit, remove, removeLabel }) => {
            const title = [label, detail, status].filter(Boolean).join(" · ");
            const content = (
              <>
                <span className="yomni-draft-mark">{icon}</span>
                <span>{label}</span>
                {detail && <small>{detail}</small>}
                {edit && <ChevronDown size={11} aria-hidden />}
              </>
            );
            return (
              <motion.div
                key={id}
                className="yomni-draft-tag"
                data-status={status ? "attention" : "ready"}
                layout={reduce ? false : "position"}
                initial={reduce ? false : { opacity: 0, y: 4, scale: 0.94 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, scale: reduce ? 1 : 0.94 }}
                transition={{ duration: reduce ? 0 : 0.15, ease: "easeOut" }}
              >
                <Tooltip content={title}>
                  {edit ? (
                    <Button
                      className="yomni-draft-tag-main"
                      type="button"
                      variant="ghost"
                      size="small"
                      aria-label={title}
                      disabled={disabled}
                      onClick={edit}
                    >
                      {content}
                    </Button>
                  ) : (
                    <span className="yomni-draft-tag-main">{content}</span>
                  )}
                </Tooltip>
                <Tooltip content={removeLabel}>
                  <IconButton
                    type="button"
                    variant="ghost"
                    disabled={disabled}
                    aria-label={removeLabel}
                    onClick={remove}
                  >
                    <X size={12} aria-hidden />
                  </IconButton>
                </Tooltip>
              </motion.div>
            );
          },
        )}
      </AnimatePresence>
    </div>
  );
}
