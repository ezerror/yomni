import { Tooltip } from "./tooltip.js";
"use client";
import { useId, type ReactNode, type HTMLAttributes, type FormHTMLAttributes } from "react";
import { ChevronDown } from "lucide-react";
import { cx } from "./provider.js";
export interface SettingsPageProps { title: string; description?: string; actions?: ReactNode; children: ReactNode; className?: string; }
export function SettingsPage({ title, description, actions, children, className }: SettingsPageProps) { return <div className={cx("mu-settings-page", className)}><header className="mu-settings-heading"><div><h1>{title}</h1>{description && <p>{description}</p>}</div>{actions && <div className="mu-settings-heading-actions">{actions}</div>}</header>{children}</div>; }
export interface SettingsPanelProps extends HTMLAttributes<HTMLElement> { title: string; description?: string; variant?: "card" | "preferences"; children: ReactNode; }
export function SettingsPanel({ title, description, variant = "card", children, className, ...props }: SettingsPanelProps) {
  const id = useId();
  return <section {...props} className={cx("mu-settings-panel", variant === "preferences" && "mu-settings-panel-preferences", className)} aria-labelledby={id}><h2 id={id}>{title}</h2><div className="mu-settings-panel-body">{description && <p className="mu-settings-panel-description">{description}</p>}{children}</div></section>;
}
export interface FormProps extends FormHTMLAttributes<HTMLFormElement> { columns?: 1 | 2; children: ReactNode; }
export function Form({ columns = 1, children, className, onSubmit, ...props }: FormProps) { return <form {...props} className={cx("mu-form", columns === 2 && "mu-form-two", className)} onSubmit={onSubmit ?? ((event) => event.preventDefault())}>{children}</form>; }
export interface FormItemProps extends HTMLAttributes<HTMLDivElement> { label: string; description?: string; variant?: "stacked" | "inline"; labelTone?: "default" | "muted"; bordered?: boolean; span?: 1 | "full"; children: ReactNode; }
export function FormItem({ label, description, variant = "stacked", labelTone = "default", bordered = false, span = 1, children, className, ...props }: FormItemProps) { return <div {...props} className={cx("mu-form-item", `mu-form-item-${variant}`, labelTone === "muted" && "mu-form-item-muted", bordered && "mu-form-item-bordered", span === "full" && "mu-form-item-full", className)}><div className="mu-form-item-copy"><strong>{label}</strong>{description && <small>{description}</small>}</div><div className="mu-form-item-control">{children}</div></div>; }
export interface SettingsMetric { icon: ReactNode; value: ReactNode; label: string; title?: string; }
export function SettingsSummary({ items }: { items: readonly SettingsMetric[] }) { return <div className="mu-settings-summary">{items.map((item) => <div className="mu-settings-metric" key={item.label}><span className="mu-settings-metric-icon">{item.icon}</span><span><Tooltip content={item.title}><strong >{item.value}</strong></Tooltip><small>{item.label}</small></span></div>)}</div>; }
export interface SettingsColumnsProps extends HTMLAttributes<HTMLDivElement> { columns?: 1 | 2; children: ReactNode; }
export function SettingsColumns({ columns = 2, children, className, ...props }: SettingsColumnsProps) { return <div {...props} className={cx("mu-settings-columns", columns === 2 && "mu-settings-columns-two", className)}>{children}</div>; }
export function FieldRow({ children, className }: { children: ReactNode; className?: string }) { return <div className={cx("mu-field-row", className)}>{children}</div>; }
export function SettingsDisclosure({ title, description, children, defaultOpen = false, className }: { title: string; description?: string; children: ReactNode; defaultOpen?: boolean; className?: string }) { return <details className={cx("mu-settings-disclosure", className)} open={defaultOpen}><summary><span><strong>{title}</strong>{description && <small>{description}</small>}</span><ChevronDown size={16} /></summary><div className="mu-settings-disclosure-body">{children}</div></details>; }
