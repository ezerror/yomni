"use client";
import { useId, useState, type ReactNode } from "react";
import { Download, Pencil, Plug, RotateCcw, Trash2 } from "./icons.js";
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
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  onConfigure?: () => void;
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  onReset?: () => void;
  onTest?: () => void;
  onRemove?: () => void;
  onDownload?: () => void;
  downloading?: boolean;
  disabled?: boolean;
  enableDisabled?: boolean;
  density?: "default" | "compact";
  labels?: {
    edit?: string;
    reset?: string;
    test?: string;
    remove?: string;
    download?: string;
    enabled?: string;
  };
  children?: ReactNode;
  className?: string;
}

export function ModelCard({
  id,
  title,
  subtitle,
  icon,
  badges,
  expanded = false,
  onExpandedChange,
  onConfigure,
  enabled,
  onEnabledChange,
  onReset,
  onTest,
  onRemove,
  onDownload,
  downloading,
  disabled,
  enableDisabled,
  density = "default",
  labels,
  children,
  className,
}: ModelCardProps) {
  const reduced = useReducedMotion();
  const [resetting, setResetting] = useState(false);
  const action = (
    label: string,
    onClick: (() => void) | undefined,
    icon: ReactNode,
    actionClass?: string,
  ) =>
    onClick && (
      <Button
        variant="quiet"
        size="icon"
        className={actionClass}
        disabled={disabled}
        aria-label={label}
        title={label}
        onClick={onClick}
      >
        {icon}
      </Button>
    );
  const heading = (
    <span>
      <strong>{title}</strong>
      {subtitle && <small>{subtitle}</small>}
    </span>
  );
  return (
    <article
      className={cx(
        "yomni-model-card",
        density === "compact" && "yomni-model-card-compact",
        enabled && "yomni-model-card-enabled",
        expanded && "yomni-model-card-expanded",
        className,
      )}
      data-model-id={id}
    >
      <header className="yomni-model-card-header">
        <Icon size="small" tint="soft" aria-hidden="true">
          {icon}
        </Icon>
        {onConfigure || onExpandedChange ? (
          <button
            className="yomni-model-card-title"
            type="button"
            disabled={disabled}
            aria-expanded={onConfigure ? undefined : expanded}
            onClick={() =>
              onConfigure ? onConfigure() : onExpandedChange?.(!expanded)
            }
          >
            {heading}
            <Pencil size={15} aria-hidden />
          </button>
        ) : (
          <div className="yomni-model-card-title yomni-model-card-title-static">
            {heading}
          </div>
        )}
        {badges}
        <div className="yomni-model-card-actions">
          {onDownload && (
            <Button
              variant="quiet"
              size="icon"
              disabled={disabled}
              loading={downloading}
              aria-label={labels?.download ?? "Download"}
              title={labels?.download ?? "Download"}
              onClick={onDownload}
            >
              {!downloading && <Download size={16} />}
            </Button>
          )}
          {action(
            labels?.reset ?? "Reset",
            onReset &&
              (() => {
                onReset();
                setResetting(true);
                window.setTimeout(() => setResetting(false), reduced ? 0 : 520);
              }),
            <RotateCcw size={16} />,
            resetting ? "yomni-model-card-resetting" : undefined,
          )}
          {action(labels?.test ?? "Test", onTest, <Plug size={16} />)}
          {action(labels?.remove ?? "Remove", onRemove, <Trash2 size={16} />)}
          <Switch
            label={labels?.enabled ?? title}
            checked={enabled}
            onCheckedChange={onEnabledChange}
            disabled={disabled || enableDisabled}
          />
        </div>
      </header>
      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            className="yomni-model-card-reveal"
            initial={reduced ? false : { height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={
              reduced
                ? { height: 0, opacity: 0, transition: { duration: 0 } }
                : { height: 0, opacity: 0 }
            }
            transition={
              reduced
                ? { duration: 0 }
                : {
                    height: { duration: 0.26, ease: [0.22, 1, 0.36, 1] },
                    opacity: { duration: 0.18 },
                  }
            }
          >
            <div className="yomni-model-card-details">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </article>
  );
}

export function ModelCardSection({
  title,
  children,
  className,
}: {
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cx("yomni-model-card-section", className)}>
      <h4>{title}</h4>
      {children}
    </section>
  );
}

/** Shared two-column configuration surface: editable controls and published facts. */
export function ModelDetailLayout({
  controls,
  facts,
}: {
  controls: ReactNode;
  facts: ReactNode;
}) {
  return (
    <div className="yomni-model-detail-layout">
      <div>{controls}</div>
      <div>{facts}</div>
    </div>
  );
}

export function ModelFact({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="yomni-model-fact">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** Native radio semantics, including arrow keys; selection never shares hover state. */
export function ModelOptionGroup({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange(value: string): void;
}) {
  const name = useId();
  const columns =
    options.length <= 4 ? options.length : Math.ceil(options.length / 2);
  return (
    <div
      className="yomni-model-options"
      role="radiogroup"
      aria-label={label}
      style={{
        gridTemplateColumns: `repeat(${Math.max(1, columns)}, minmax(0, 1fr))`,
      }}
    >
      {options.map((option) => (
        <label key={option.value} data-selected={option.value === value}>
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={option.value === value}
            onChange={() => onChange(option.value)}
          />
          <span>{option.label}</span>
        </label>
      ))}
    </div>
  );
}
