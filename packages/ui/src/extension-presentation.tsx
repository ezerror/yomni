"use client";
import { useState, type ReactNode, type HTMLAttributes } from "react";
import { ArrowLeft, ChevronDown } from "./icons.js";
import { Button } from "./primitives.js";
import { ManageItem, ManageList, type ManageItemProps } from "./manage-item.js";
import { cx } from "./provider.js";
/** Shared compact presentation for installed and independently supplied extensions. */
export function ExtensionCatalogItem(props: ManageItemProps) {
  return (
    <ManageItem
      {...props}
      variant="card"
      density="default"
      className={cx("yomni-extension-catalog-item", props.className)}
    />
  );
}
export function ExtensionDetailHeader({
  title,
  description,
  icon,
  metadata,
  actions,
  onBack,
  backLabel,
}: {
  title: string;
  description?: string | undefined;
  icon: ReactNode;
  metadata?: ReactNode;
  actions?: ReactNode;
  onBack(): void;
  backLabel: string;
}) {
  return (
    <div className="yomni-extension-detail-header">
      <Button
        variant="quiet"
        size="small"
        className="yomni-extension-back"
        onClick={onBack}
      >
        <ArrowLeft size={14} />
        {backLabel}
      </Button>
      <div className="yomni-extension-identity">
        <div className="yomni-extension-identity-icon">{icon}</div>
        <div className="yomni-extension-identity-copy">
          <h1>{title}</h1>
          {description && <p>{description}</p>}
          {metadata && (
            <div className="yomni-extension-identity-meta">{metadata}</div>
          )}
        </div>
        <div className="yomni-extension-identity-actions">{actions}</div>
      </div>
    </div>
  );
}

export function ExtensionCatalogList({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <ManageList {...props} className={cx("yomni-extension-catalog", className)} />
  );
}

/** Compact disclosure for a secondary group in an extension catalog. */
export function ExtensionCatalogGroup({
  label,
  count,
  expanded = false,
  children,
}: {
  label: string;
  count: number;
  expanded?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const shown = expanded || open;
  return (
    <section className="yomni-extension-catalog-group">
      <Button
        variant="quiet"
        className="yomni-extension-group-toggle"
        aria-expanded={shown}
        onClick={() => setOpen(!open)}
      >
        <ChevronDown
          size={14}
          style={{ transform: shown ? undefined : "rotate(-90deg)" }}
          aria-hidden
        />
        {label}
        <span>{count}</span>
      </Button>
      {shown && children}
    </section>
  );
}
