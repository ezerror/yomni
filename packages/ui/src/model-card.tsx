"use client";
import { useState, type ReactNode } from "react";
import { Pencil, Plug, RotateCcw, Trash2 } from "./icons.js";
import { Button, Switch } from "./primitives.js";
import { cx } from "./provider.js";
import { useUiReducedMotion as useReducedMotion } from "./provider.js";
import { Icon } from "./icon.js";
import { AnimatePresence, motion } from "motion/react";

export interface ModelCardProps {
  id: string;
  title: string;
  subtitle?: string;
  icon: ReactNode;
  badges?: ReactNode;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  onReset?: () => void;
  onTest?: () => void;
  onRemove?: () => void;
  labels?: { edit?: string; reset?: string; test?: string; remove?: string; enabled?: string };
  children?: ReactNode;
  className?: string;
}

export function ModelCard({ id, title, subtitle, icon, badges, expanded, onExpandedChange, enabled, onEnabledChange, onReset, onTest, onRemove, labels, children, className }: ModelCardProps) {
  const reduced = useReducedMotion();
  const [resetting, setResetting] = useState(false);
  const action = (label: string, onClick: (() => void) | undefined, icon: ReactNode, actionClass?: string) => onClick && <Button variant="quiet" size="icon" className={actionClass} aria-label={label} title={label} onClick={onClick}>{icon}</Button>;
  return <article className={cx("mu-model-card", enabled && "mu-model-card-enabled", expanded && "mu-model-card-expanded", className)} data-model-id={id}>
    <header className="mu-model-card-header">
      <Icon size="small" tint="soft" aria-hidden="true">{icon}</Icon>
      <button className="mu-model-card-title" type="button" aria-expanded={expanded} onClick={() => onExpandedChange(!expanded)}><span><strong>{title}</strong>{subtitle && <small>{subtitle}</small>}</span><Pencil size={15} aria-hidden /></button>
      {badges}
      <div className="mu-model-card-actions">{action(labels?.reset ?? "Reset", onReset && (() => { onReset(); setResetting(true); window.setTimeout(() => setResetting(false), reduced ? 0 : 520); }), <RotateCcw size={16} />, resetting ? "mu-model-card-resetting" : undefined)}{action(labels?.test ?? "Test", onTest, <Plug size={16} />)}{action(labels?.remove ?? "Remove", onRemove, <Trash2 size={16} />)}<Switch label={labels?.enabled ?? title} checked={enabled} onCheckedChange={onEnabledChange} /></div>
    </header>
    <AnimatePresence initial={false}>{expanded && <motion.div className="mu-model-card-reveal" initial={reduced ? false : { height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={reduced ? { height: 0, opacity: 0, transition: { duration: 0 } } : { height: 0, opacity: 0 }} transition={reduced ? { duration: 0 } : { height: { duration: .26, ease: [.22, 1, .36, 1] }, opacity: { duration: .18 } }}><div className="mu-model-card-details">{children}</div></motion.div>}</AnimatePresence>
  </article>;
}

export function ModelCardSection({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return <section className={cx("mu-model-card-section", className)}><h4>{title}</h4>{children}</section>;
}
