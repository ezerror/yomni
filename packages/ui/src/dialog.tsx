"use client";
import type { ReactNode } from "react";
import { Info, X } from "./icons.js";
import { Dialog as RDialog } from "radix-ui";
import { Tooltip } from "./tooltip.js";
import { cx, useUi } from "./provider.js";

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  footerStart?: ReactNode;
  icon?: ReactNode;
  size?: "default" | "wide" | "compact" | "form";
  className?: string;
  presentation?: "modal" | "inline";
}

export function Dialog({ open, onOpenChange, onEscapeKeyDown, title, description, children, footer, footerStart, icon, size = "default", className, presentation = "modal" }: DialogProps) {
  const { portal, locale } = useUi();
  if (presentation === "inline") return <section className={cx("mu-dialog", "mu-dialog-inline", size !== "default" && `mu-dialog-${size}`, className)} aria-label={title}>
    <header className="mu-dialog-header"><span className="mu-dialog-icon" aria-hidden="true">{icon ?? <Info size={16} />}</span><div className="mu-dialog-heading"><h2>{title}</h2>{description && <p>{description}</p>}</div></header>
    <div className="mu-dialog-body">{children}</div>
    {(footer || footerStart) && <footer className="mu-dialog-footer">{footerStart && <div className="mu-dialog-footer-start">{footerStart}</div>}{footer && <div className="mu-dialog-footer-actions">{footer}</div>}</footer>}
  </section>;
  return <RDialog.Root open={open} onOpenChange={onOpenChange}>
    <RDialog.Portal container={portal ?? undefined}>
      <RDialog.Overlay className="mu-dialog-overlay" />
      <RDialog.Content
        className={cx("mu-dialog", size !== "default" && `mu-dialog-${size}`, className)}
        onEscapeKeyDown={onEscapeKeyDown}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus({ preventScroll: true });
        }}
      >
        <header className="mu-dialog-header"><span className="mu-dialog-icon" aria-hidden="true">{icon ?? <Info size={16} />}</span><div className="mu-dialog-heading"><RDialog.Title>{title}</RDialog.Title>{description && <RDialog.Description>{description}</RDialog.Description>}</div><Tooltip content={locale === "en" ? "Close" : "关闭"}><RDialog.Close className="mu-dialog-close" aria-label={locale === "en" ? "Close" : "关闭"}><X size={14} /></RDialog.Close></Tooltip></header>
        <div className="mu-dialog-body">{children}</div>
        {(footer || footerStart) && <footer className="mu-dialog-footer">{footerStart && <div className="mu-dialog-footer-start">{footerStart}</div>}{footer && <div className="mu-dialog-footer-actions">{footer}</div>}</footer>}
      </RDialog.Content>
    </RDialog.Portal>
  </RDialog.Root>;
}

export function DialogSection({ title, description, actions, children, className }: { title: string; description?: string; actions?: ReactNode; children: ReactNode; className?: string }) {
  return <section className={cx("mu-dialog-section", className)}><header className="mu-dialog-section-heading"><div><h3>{title}</h3>{description && <p>{description}</p>}</div>{actions && <div>{actions}</div>}</header>{children}</section>;
}

export function DialogNotice({ children, tone = "default" }: { children: ReactNode; tone?: "default" | "error" | "success" | "warning" }) {
  return <div className={cx("mu-dialog-notice", tone !== "default" && `mu-dialog-notice-${tone}`)} role={tone === "error" ? "alert" : "status"}>{children}</div>;
}

export function DialogInset({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cx("mu-dialog-inset", className)}>{children}</section>;
}
