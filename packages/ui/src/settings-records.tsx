"use client";
import { useId, type ReactNode } from "react";
import { ArrowLeft, ChevronRight, Info } from "./icons.js";
import { Button, IconButton } from "./primitives.js";
import { Tooltip } from "./tooltip.js";
import { cx, useLabel } from "./provider.js";
import { SettingsPage, SettingsToolbar } from "./settings.js";

/** Shared settings collection shell. Data, filtering and persistence stay with its owner. */
export function SettingsRecords({
  title,
  description,
  actions,
  toolbar,
  children,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  toolbar?: ReactNode;
  children: ReactNode;
}) {
  return (
    <SettingsPage
      className="yomni-settings-records"
      variant="collection"
      width="wide"
      title={title}
      description={description}
      actions={actions}
    >
      {toolbar && (
        <SettingsToolbar className="yomni-records-toolbar">
          {toolbar}
        </SettingsToolbar>
      )}
      <div className="yomni-records-content">{children}</div>
    </SettingsPage>
  );
}

/** One openable settings record; trailing actions are separate keyboard targets. */
export function SettingsRecord({
  title,
  description,
  icon,
  metadata,
  actions,
  onOpen,
}: {
  title: string;
  description?: string;
  icon: ReactNode;
  metadata?: ReactNode;
  actions?: ReactNode;
  onOpen(): void;
}) {
  const t = useLabel();
  return (
    <article className="yomni-settings-record">
      <Button
        variant="ghost"
        className="yomni-record-open"
        onClick={onOpen}
        aria-label={`${t("编辑", "Edit ")}${title}`}
      >
        <span className="yomni-record-avatar" aria-hidden="true">
          {icon}
        </span>
        <span className="yomni-record-copy">
          <strong>{title}</strong>
          {description && <span>{description}</span>}
        </span>
        {metadata && <span className="yomni-record-meta">{metadata}</span>}
        <ChevronRight size={15} className="yomni-record-chevron" />
      </Button>
      {actions && <div className="yomni-record-actions">{actions}</div>}
    </article>
  );
}

/** Full-width editor with one save boundary, for plugin and native settings alike. */
export function SettingsRecordEditor({
  title,
  subtitle,
  icon,
  backLabel,
  onBack,
  actions,
  footer,
  children,
  disabled,
}: {
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  backLabel: string;
  onBack(): void;
  actions?: ReactNode;
  footer: ReactNode;
  children: ReactNode;
  disabled?: boolean;
}) {
  return (
    <main className="yomni-settings-page yomni-settings-record-editor">
      <header className="yomni-record-editor-header">
        <Button variant="ghost" size="small" onClick={onBack}>
          <ArrowLeft size={15} />
          {backLabel}
        </Button>
        <div className="yomni-records-actions">{actions}</div>
      </header>
      <div className="yomni-record-editor-title">
        {icon && <span className="yomni-record-avatar">{icon}</span>}
        <div>
          <h1>{title}</h1>
          {subtitle && <p>{subtitle}</p>}
        </div>
      </div>
      <fieldset
        className="yomni-record-editor-body"
        disabled={disabled}
        aria-label={title}
      >
        {children}
      </fieldset>
      <footer className="yomni-record-editor-footer">{footer}</footer>
    </main>
  );
}

export function SettingsEditorSection({
  title,
  description,
  help,
  children,
  className,
}: {
  title: string;
  description?: string;
  help?: string;
  children: ReactNode;
  className?: string;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className={cx("yomni-settings-editor-section", className)}
    >
      <header>
        <div className="yomni-settings-panel-label">
          <h2 id={id}>{title}</h2>
          {help && (
            <Tooltip content={help}>
              <IconButton
                variant="quiet"
                size="icon"
                className="yomni-settings-row-help"
                aria-label={title}
              >
                <Info size={13} aria-hidden />
              </IconButton>
            </Tooltip>
          )}
        </div>
        {description && <p>{description}</p>}
      </header>
      <div className="yomni-editor-section-fields">{children}</div>
    </section>
  );
}
