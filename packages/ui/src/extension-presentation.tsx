"use client";
import type { ReactNode, HTMLAttributes } from "react";
import { ArrowLeft } from "lucide-react";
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
      className={cx("mu-extension-catalog-item", props.className)}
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
    <div className="mu-extension-detail-header">
      <Button
        variant="quiet"
        size="small"
        className="mu-extension-back"
        onClick={onBack}
      >
        <ArrowLeft size={14} />
        {backLabel}
      </Button>
      <div className="mu-extension-identity">
        <div className="mu-extension-identity-icon">{icon}</div>
        <div className="mu-extension-identity-copy">
          <h1>{title}</h1>
          {description && <p>{description}</p>}
          {metadata && (
            <div className="mu-extension-identity-meta">{metadata}</div>
          )}
        </div>
        <div className="mu-extension-identity-actions">{actions}</div>
      </div>
    </div>
  );
}

export function ExtensionCatalogList({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <ManageList {...props} className={cx("mu-extension-catalog", className)} />
  );
}
