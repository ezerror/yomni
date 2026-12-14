"use client";
import {
  useId,
  type ReactNode,
  type HTMLAttributes,
  type FormHTMLAttributes,
} from "react";
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Info,
} from "./icons.js";
import { UiProvider, useLabel, type UiProviderProps } from "./provider.js";
import { cx } from "./provider.js";
import { Button, IconButton } from "./primitives.js";
import { Tooltip } from "./tooltip.js";
export {
  SettingsLeaveGuard,
  requestSettingsNavigation,
} from "./settings-leave-guard.js";

/** Shared theme boundary for settings rendered in slots or isolated documents. */
export function SettingsSurface({ className, ...props }: UiProviderProps) {
  return (
    <UiProvider
      inheritTheme
      density="compact"
      {...props}
      className={cx("yomni-settings-codex", className)}
    />
  );
}
export interface SettingsPageProps {
  title: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  variant?: "default" | "collection";
  width?: "standard" | "wide";
}
/** The same heading hierarchy for settings shells with custom navigation. */
export function SettingsHeading({
  title,
  description,
  actions,
}: Pick<SettingsPageProps, "title" | "description" | "actions">) {
  return (
    <header className="yomni-settings-heading">
      <div>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && (
        <div className="yomni-settings-heading-actions">{actions}</div>
      )}
    </header>
  );
}
export function SettingsPage({
  title,
  description,
  actions,
  children,
  className,
  variant = "default",
  width = "standard",
}: SettingsPageProps) {
  return (
    <div
      className={cx(
        "yomni-settings-page",
        width === "wide" && "yomni-settings-page-wide",
        variant === "collection" && "yomni-settings-page-collection",
        className,
      )}
    >
      <SettingsHeading
        title={title}
        {...(description ? { description } : {})}
        {...(actions ? { actions } : {})}
      />
      {children}
    </div>
  );
}
/** Host-owned vertical layout for independently provided settings items. */
export function SettingsExtensionItems({
  children,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...props} className={cx("yomni-settings-extension-items", className)}>
      {children}
    </div>
  );
}
export interface SettingsPanelProps extends HTMLAttributes<HTMLElement> {
  title: string;
  description?: string;
  /** Supplementary guidance, available through the shared heading tooltip. */
  help?: string;
  variant?: "card" | "preferences";
  actions?: ReactNode;
  children: ReactNode;
}
export function SettingsPanel({
  title,
  description,
  help,
  variant = "card",
  actions,
  children,
  className,
  ...props
}: SettingsPanelProps) {
  const id = useId();
  return (
    <section
      {...props}
      className={cx(
        "yomni-settings-panel",
        variant === "preferences" && "yomni-settings-panel-preferences",
        className,
      )}
      aria-labelledby={id}
    >
      <div className="yomni-settings-panel-heading">
        <div className="yomni-settings-panel-label">
          <h2 id={id}>{title}</h2>
          {help && (
            <Tooltip content={help}>
              <IconButton
                variant="ghost"
                size="icon"
                className="yomni-settings-panel-help"
                aria-label={title}
              >
                <Info size={14} aria-hidden />
              </IconButton>
            </Tooltip>
          )}
        </div>
        {actions && (
          <div className="yomni-settings-panel-actions">{actions}</div>
        )}
      </div>
      <div className="yomni-settings-panel-body">
        {description && (
          <p className="yomni-settings-panel-description">{description}</p>
        )}
        {children}
      </div>
    </section>
  );
}
export interface FormProps extends FormHTMLAttributes<HTMLFormElement> {
  columns?: 1 | 2;
  children: ReactNode;
}
export function Form({
  columns = 1,
  children,
  className,
  onSubmit,
  ...props
}: FormProps) {
  return (
    <form
      {...props}
      className={cx("yomni-form", columns === 2 && "yomni-form-two", className)}
      onSubmit={onSubmit ?? ((event) => event.preventDefault())}
    >
      {children}
    </form>
  );
}
export interface FormItemProps extends HTMLAttributes<HTMLDivElement> {
  label: string;
  description?: string;
  help?: string;
  variant?: "stacked" | "inline";
  labelTone?: "default" | "muted";
  bordered?: boolean;
  span?: 1 | "full";
  controlWidth?: "short" | "normal" | "long";
  children: ReactNode;
}
export function FormItem({
  label,
  description,
  help,
  variant = "stacked",
  labelTone = "default",
  bordered = false,
  span = 1,
  controlWidth = "normal",
  children,
  className,
  ...props
}: FormItemProps) {
  return (
    <div
      {...props}
      className={cx(
        "yomni-form-item",
        "yomni-settings-row",
        `yomni-form-item-${variant}`,
        `yomni-form-item-control-${controlWidth}`,
        labelTone === "muted" && "yomni-form-item-muted",
        bordered && "yomni-form-item-bordered",
        span === "full" && "yomni-form-item-full",
        className,
      )}
    >
      <div className="yomni-form-item-copy">
        <span className="yomni-settings-row-label">
          <strong>{label}</strong>
          {help && (
            <Tooltip content={help}>
              <IconButton
                variant="quiet"
                size="icon"
                className="yomni-settings-row-help"
                aria-label={label}
              >
                <Info size={13} aria-hidden />
              </IconButton>
            </Tooltip>
          )}
        </span>
        {description && <small>{description}</small>}
      </div>
      <div className="yomni-form-item-control">{children}</div>
    </div>
  );
}
/** A shared empty state for settings collections, including a useful next action. */
export function SettingsEmptyState({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="yomni-settings-empty" role="status">
      <strong>{title}</strong>
      {description && <p>{description}</p>}
      {actions && <div className="yomni-settings-actions">{actions}</div>}
    </div>
  );
}

/** One wrapping toolbar for collection filters and secondary actions. */
export function SettingsToolbar({
  children,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...props} className={cx("yomni-settings-toolbar", className)}>
      {children}
    </div>
  );
}

/** Related form actions stay together and appear only while the form is dirty. */
export function SettingsFormActions({
  children,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...props} className={cx("yomni-settings-form-actions", className)}>
      {children}
    </div>
  );
}

/** A master/detail view that becomes a list-to-detail flow in a narrow container. */
export function SettingsSplitView({
  navigation,
  children,
  detailOpen,
  onBack,
  backLabel,
  className,
}: {
  navigation: ReactNode;
  children: ReactNode;
  detailOpen: boolean;
  onBack(): void;
  backLabel: string;
  className?: string;
}) {
  return (
    <div
      className={cx("yomni-settings-split", className)}
      data-view={detailOpen ? "detail" : "list"}
    >
      <div className="yomni-settings-split-layout">
        <div className="yomni-settings-split-navigation">{navigation}</div>
        <div className="yomni-settings-split-detail">
          <Button
            variant="quiet"
            className="yomni-settings-split-back"
            onClick={onBack}
          >
            <ArrowLeft size={14} />
            {backLabel}
          </Button>
          {children}
        </div>
      </div>
    </div>
  );
}
export interface SettingsMetric {
  icon: ReactNode;
  value: ReactNode;
  label: string;
  title?: string;
}
export function SettingsSummary({
  items,
}: {
  items: readonly SettingsMetric[];
}) {
  return (
    <div className="yomni-settings-summary">
      {items.map((item) => (
        <div className="yomni-settings-metric" key={item.label}>
          <span className="yomni-settings-metric-icon">{item.icon}</span>
          <span>
            <strong>{item.value}</strong>
            <small>{item.label}</small>
          </span>
        </div>
      ))}
    </div>
  );
}
export interface SettingsColumnsProps extends HTMLAttributes<HTMLDivElement> {
  columns?: 1 | 2;
  children: ReactNode;
}
export function SettingsColumns({
  columns = 2,
  children,
  className,
  ...props
}: SettingsColumnsProps) {
  return (
    <div
      {...props}
      className={cx(
        "yomni-settings-columns",
        columns === 2 && "yomni-settings-columns-two",
        className,
      )}
    >
      {children}
    </div>
  );
}
export function FieldRow({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={cx("yomni-field-row", className)}>{children}</div>;
}
export function SettingsDisclosure({
  title,
  description,
  children,
  defaultOpen = false,
  className,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  defaultOpen?: boolean;
  className?: string;
}) {
  return (
    <details
      className={cx("yomni-settings-disclosure", className)}
      open={defaultOpen}
    >
      <summary>
        <span>
          <strong>{title}</strong>
          {description && <small>{description}</small>}
        </span>
        <ChevronDown size={16} />
      </summary>
      <div className="yomni-settings-disclosure-body">{children}</div>
    </details>
  );
}

export interface SettingsBreadcrumbsProps {
  items: readonly { label: string; onSelect?: () => void }[];
  onBack?: () => void;
  onForward?: () => void;
}
export function SettingsBreadcrumbs({
  items,
  onBack,
  onForward,
}: SettingsBreadcrumbsProps) {
  const t = useLabel();
  return (
    <nav
      className="yomni-settings-breadcrumbs"
      aria-label={t("设置路径", "Settings path")}
    >
      <div className="yomni-settings-breadcrumb-history">
        <Tooltip content={t("返回", "Back")}>
          <button
            type="button"
            aria-label={t("返回", "Back")}
            disabled={!onBack}
            onClick={onBack}
          >
            <ArrowLeft size={16} />
          </button>
        </Tooltip>
        <Tooltip content={t("前进", "Forward")}>
          <button
            type="button"
            aria-label={t("前进", "Forward")}
            disabled={!onForward}
            onClick={onForward}
          >
            <ArrowRight size={16} />
          </button>
        </Tooltip>
      </div>
      <ol>
        {items.map((item, index) => (
          <li key={`${index}:${item.label}`}>
            {index > 0 && <ChevronRight size={12} aria-hidden="true" />}
            {item.onSelect ? (
              <button type="button" onClick={item.onSelect}>
                {item.label}
              </button>
            ) : (
              <span
                aria-current={index === items.length - 1 ? "page" : undefined}
              >
                {item.label}
              </span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

export * from "./settings-atlas.js";
export * from "./settings-trend.js";
