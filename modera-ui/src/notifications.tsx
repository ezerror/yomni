"use client";
import { useEffect, useState, type ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";
import { Bell, CircleCheck, CircleAlert, Info, X } from "lucide-react";
import { Tooltip } from "./tooltip.js";

export interface NotificationCardProps {
  title: string;
  description?: string;
  meta?: string;
  level?: "info" | "success" | "warning" | "error";
  unread?: boolean;
  pending?: boolean;
  pendingLabel?: string;
  actions?: ReactNode;
  onClose?: (() => void) | undefined;
  closeLabel?: string;
}
export function NotificationCard({
  title,
  description,
  meta,
  level = "info",
  unread,
  pending,
  pendingLabel = "待处理",
  actions,
  onClose,
  closeLabel = "关闭提醒",
}: NotificationCardProps) {
  const Icon =
    level === "success"
      ? CircleCheck
      : level === "warning" || level === "error"
        ? CircleAlert
        : Info;
  return (
    <article
      className="mu-notification-card"
      data-level={level}
      data-unread={unread || undefined}
    >
      <span className="mu-notification-status">
        <Icon size={19} />
      </span>
      <div className="mu-notification-content">
        <div className="mu-notification-title">
          <strong>{title}</strong>
          {unread && <span className="mu-notification-dot" />}
        </div>
        {description && <p>{description}</p>}
        {(meta || pending) && (
          <div className="mu-notification-meta">
            <span>{meta}</span>
            {pending && (
              <span className="mu-notification-pending">{pendingLabel}</span>
            )}
          </div>
        )}
        {actions && <div className="mu-notification-actions">{actions}</div>}
      </div>
      {onClose && (
        <Tooltip content={closeLabel}>
          <button
            className="mu-notification-close"
            aria-label={closeLabel}
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </Tooltip>
      )}
    </article>
  );
}
export function NotificationStack({
  children,
  expanded = true,
  count,
  onExpandedChange,
  expandLabel = "展开消息",
  collapseLabel = "收起消息",
}: {
  children: ReactNode[];
  expanded?: boolean;
  count: number;
  onExpandedChange?: (expanded: boolean) => void;
  expandLabel?: string;
  collapseLabel?: string;
}) {
  const reduced = useReducedMotion();
  return (
    <div className="mu-notification-stack" data-expanded={expanded}>
      {children.map((child, index) => (
        <motion.div
          key={index}
          initial={false}
          animate={{
            opacity: expanded || index === 0 ? 1 : 0.5,
            scale: expanded ? 1 : 1 - Math.min(index, 2) * 0.035,
          }}
          transition={{ duration: reduced ? 0 : 0.2 }}
          className="mu-notification-stack-item"
          style={
            !expanded
              ? {
                  gridArea: "1 / 1",
                  transformOrigin: "bottom",
                  translate: `0 ${Math.min(index, 2) * 7}px`,
                  zIndex: children.length - index,
                }
              : undefined
          }
          inert={!expanded && index !== 0 ? true : undefined}
        >
          {child}
        </motion.div>
      ))}
      {onExpandedChange && (
        <button
          className="mu-notification-stack-footer"
          onClick={() => onExpandedChange(!expanded)}
        >
          <Bell size={14} />
          <span>{count}</span>
          {expanded ? collapseLabel : expandLabel}
        </button>
      )}
    </div>
  );
}
export function NotificationBanner({
  children,
  onDismiss,
  persistent = false,
  duration = 5000,
}: {
  children: ReactNode;
  onDismiss: () => void;
  persistent?: boolean;
  duration?: number;
}) {
  const [paused, setPaused] = useState(false);
  const reduced = useReducedMotion();
  useEffect(() => {
    if (persistent || paused) return;
    const timer = setTimeout(onDismiss, duration);
    return () => clearTimeout(timer);
  }, [persistent, paused, duration, onDismiss]);
  return (
    <motion.div
      className="mu-notification-banner"
      role="status"
      aria-live="polite"
      initial={{ opacity: 0, y: reduced ? 0 : 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduced ? 0 : 0.2 }}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          setPaused(false);
      }}
    >
      {children}
    </motion.div>
  );
}
