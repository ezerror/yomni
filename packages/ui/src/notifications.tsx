"use client";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
  type ReactNode,
} from "react";
import { motion, useReducedMotion } from "motion/react";
import { Bell, CircleCheck, CircleAlert, Info, X, Check, Eye } from "./icons.js";
import { Tooltip } from "./tooltip.js";

export interface NotificationCardProps {
  title: string;
  description?: string;
  meta?: string;
  level?: "info" | "success" | "warning" | "error";
  unread?: boolean;
  pending?: boolean;
  pendingLabel?: string;
  status?: "read" | "processed" | undefined;
  statusLabel?: string;
  actions?: ReactNode;
  children?: ReactNode;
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
  status,
  statusLabel = status === "processed" ? "已处理" : "已阅",
  actions,
  children,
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
      className="yomni-notification-card"
      data-level={level}
      data-unread={unread || undefined}
      data-state={status}
    >
      <span className="yomni-notification-status">
        <Icon size={19} />
      </span>
      <div className="yomni-notification-content">
        <div className="yomni-notification-title">
          <strong>{title}</strong>
          {unread && <span className="yomni-notification-dot" />}
        </div>
        {description && <p>{description}</p>}
        {(meta || pending) && (
          <div className="yomni-notification-meta">
            <span>{meta}</span>
            {pending && (
              <span className="yomni-notification-pending">{pendingLabel}</span>
            )}
          </div>
        )}
        {children && <div className="yomni-notification-body">{children}</div>}
        {actions && <NotificationActions>{actions}</NotificationActions>}
      </div>
      {onClose && (
        <Tooltip content={closeLabel}>
          <button
            className="yomni-notification-close"
            aria-label={closeLabel}
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </Tooltip>
      )}
      {status && !pending && <span className="yomni-notification-state-badge" data-state={status} aria-label={statusLabel}>
        {status === "processed" ? <Check size={23} /> : <Eye size={23} />}
        <span>{statusLabel}</span>
      </span>}
    </article>
  );
}

/** Composable primitives shared by host overlays and plugin frontends. */
export function NotificationActions({ children }: { children: ReactNode }) {
  return <div className="yomni-notification-actions">{children}</div>;
}
export interface NotificationActionButtonProps {
  children: ReactNode;
  variant?: "primary" | "secondary" | "danger";
  disabled?: boolean;
  onClick?: () => void;
}
export function NotificationActionButton({
  children,
  variant = "secondary",
  disabled,
  onClick,
}: NotificationActionButtonProps) {
  return (
    <button
      type="button"
      data-variant={variant}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
export function NotificationOptions({
  options,
  selected,
  multiple = false,
  disabled,
  onChange,
  label,
}: {
  options: { id: string; label: string }[];
  selected: string[];
  multiple?: boolean;
  disabled?: boolean;
  onChange: Dispatch<SetStateAction<string[]>>;
  label: string;
}) {
  const name = useId();
  return (
    <fieldset className="yomni-notification-options" disabled={disabled}>
      <legend className="yomni-notification-sr-only">{label}</legend>
      {options.map((option) => (
        <label key={option.id} data-selected={selected.includes(option.id)}>
          <input
            type={multiple ? "checkbox" : "radio"}
            name={name}
            value={option.id}
            checked={selected.includes(option.id)}
            onChange={(event) => {
              const checked = event.currentTarget.checked;
              onChange((current) =>
                multiple
                  ? checked
                    ? current.includes(option.id)
                      ? current
                      : [...current, option.id]
                    : current.filter((id) => id !== option.id)
                  : [option.id],
              );
            }}
          />
          <span>{option.label}</span>
        </label>
      ))}
    </fieldset>
  );
}
export function NotificationInputField({
  label,
  placeholder,
  maxLength = 4000,
  value,
  disabled,
  onChange,
}: {
  label: string;
  placeholder?: string;
  maxLength?: number;
  value: string;
  disabled?: boolean;
  onChange: (text: string) => void;
}) {
  return (
    <label className="yomni-notification-input">
      <span>{label}</span>
      <textarea
        rows={2}
        value={value}
        placeholder={placeholder}
        maxLength={maxLength}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}
export function NotificationProgress({
  value,
  label,
}: {
  value?: number;
  label: string;
}) {
  return (
    <label className="yomni-notification-progress">
      <span>{label}</span>
      <progress
        max={100}
        value={
          value === undefined ? undefined : Math.min(100, Math.max(0, value))
        }
      />
    </label>
  );
}
export interface NotificationFormProps {
  options?: { id: string; label: string }[] | undefined;
  multiple?: boolean | undefined;
  input?:
    | {
        label: string;
        placeholder?: string | undefined;
        maxLength?: number | undefined;
      }
    | undefined;
  actions: {
    id: string;
    label: string;
    variant?: "primary" | "secondary" | "danger" | undefined;
  }[];
  optionsLabel?: string;
  busyLabel?: string;
  onAction: (
    id: string,
    values: { selected: string[]; text: string },
  ) => Promise<void>;
}
export function NotificationForm({
  options,
  multiple,
  input,
  actions,
  optionsLabel = "选项",
  busyLabel = "处理中…",
  onAction,
}: NotificationFormProps) {
  const [selected, setSelected] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState("");
  return (
    <div className="yomni-notification-form" aria-busy={!!busy}>
      {options?.length ? (
        <NotificationOptions
          options={options}
          selected={selected}
          multiple={multiple}
          disabled={!!busy}
          onChange={(value) => {
            setSelected(value);
            setError("");
          }}
          label={optionsLabel}
        />
      ) : null}
      {input && (
        <NotificationInputField
          {...input}
          value={text}
          disabled={!!busy}
          onChange={(value) => {
            setText(value);
            setError("");
          }}
        />
      )}
      {error && (
        <div className="yomni-notification-error" role="alert">
          {error}
        </div>
      )}
      <NotificationActions>
        {actions.map((action) => (
          <NotificationActionButton
            key={action.id}
            variant={action.variant}
            disabled={!!busy}
            onClick={() => {
              if (busy) return;
              setBusy(action.id);
              setError("");
              void onAction(action.id, { selected, text })
                .catch((error) =>
                  setError(
                    error instanceof Error ? error.message : String(error),
                  ),
                )
                .finally(() => setBusy(undefined));
            }}
          >
            {busy === action.id ? busyLabel : action.label}
          </NotificationActionButton>
        ))}
      </NotificationActions>
    </div>
  );
}
export function NotificationStack({
  children,
  expanded = false,
  count,
  onExpandedChange,
  expandLabel = "展开消息",
  collapseLabel = "收起消息",
  hoverExpand = false,
  onViewAll,
}: {
  children: ReactNode[];
  expanded?: boolean;
  count: number;
  onExpandedChange?: (expanded: boolean) => void;
  expandLabel?: string;
  collapseLabel?: string;
  hoverExpand?: boolean;
  onViewAll?: () => void;
}) {
  const reduced = useReducedMotion();
  return (
    <div
      className="yomni-notification-stack"
      data-expanded={expanded}
      onPointerEnter={(event) => {
        if (hoverExpand && event.pointerType === "mouse")
          onExpandedChange?.(true);
      }}
      onPointerLeave={() => {
        if (hoverExpand) onExpandedChange?.(false);
      }}
      onFocusCapture={() => {
        if (hoverExpand) onExpandedChange?.(true);
      }}
      onBlurCapture={(event) => {
        if (hoverExpand && !event.currentTarget.contains(event.relatedTarget))
          onExpandedChange?.(false);
      }}
    >
      {children.map((child, index) => (
        <motion.div
          key={index}
          initial={false}
          animate={{
            opacity: expanded || index === 0 ? 1 : 0.5,
            scale: expanded ? 1 : 1 - Math.min(index, 2) * 0.035,
          }}
          transition={{ duration: reduced ? 0 : 0.2 }}
          className="yomni-notification-stack-item"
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
          className="yomni-notification-stack-footer"
          onClick={() =>
            onViewAll ? onViewAll() : onExpandedChange(!expanded)
          }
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
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  const reduced = useReducedMotion();
  useEffect(() => {
    if (persistent || paused) return;
    const timer = setTimeout(() => dismissRef.current(), duration);
    return () => clearTimeout(timer);
  }, [persistent, paused, duration]);
  return (
    <motion.div
      className="yomni-notification-banner"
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
