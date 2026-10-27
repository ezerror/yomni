"use client";
import { useId, type ReactNode } from "react";
import { ArrowLeft, ChevronRight } from "./icons.js";
import { Button } from "./primitives.js";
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
      className="mu-settings-records"
      title={title}
      description={description}
      actions={actions}
    >
      {toolbar && (
        <SettingsToolbar className="mu-records-toolbar">
          {toolbar}
        </SettingsToolbar>
      )}
      <div className="mu-records-content">{children}</div>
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
    <article className="mu-settings-record">
      <Button
        variant="ghost"
        className="mu-record-open"
        onClick={onOpen}
        aria-label={`${t("编辑", "Edit ")}${title}`}
      >
        <span className="mu-record-avatar" aria-hidden="true">
          {icon}
        </span>
        <span className="mu-record-copy">
          <strong>{title}</strong>
          <span>{description || t("尚未填写简介", "No description yet")}</span>
        </span>
        {metadata && <span className="mu-record-meta">{metadata}</span>}
        <ChevronRight size={15} className="mu-record-chevron" />
      </Button>
      {actions && <div className="mu-record-actions">{actions}</div>}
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
    <main className="mu-settings-page mu-settings-record-editor">
      <header className="mu-record-editor-header">
        <Button variant="ghost" size="small" onClick={onBack}>
          <ArrowLeft size={15} />
          {backLabel}
        </Button>
        <div className="mu-records-actions">{actions}</div>
      </header>
      <div className="mu-record-editor-title">
        {icon && <span className="mu-record-avatar">{icon}</span>}
        <div>
          <h1>{title}</h1>
          {subtitle && <p>{subtitle}</p>}
        </div>
      </div>
      <fieldset
        className="mu-record-editor-body"
        disabled={disabled}
        aria-label={title}
      >
        {children}
      </fieldset>
      <footer className="mu-record-editor-footer">{footer}</footer>
    </main>
  );
}

export function SettingsEditorSection({
  title,
  description,
  children,
  className,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className={cx("mu-settings-editor-section", className)}
    >
      <header>
        <h2 id={id}>{title}</h2>
        {description && <p>{description}</p>}
      </header>
      <div className="mu-editor-section-fields">{children}</div>
    </section>
  );
}
