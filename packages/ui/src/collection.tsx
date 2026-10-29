"use client";
import type { ReactNode } from "react";
import { cx } from "./provider.js";
import {
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "./card.js";

export interface CollectionToolbarProps {
  search: ReactNode;
  filters?: ReactNode;
  actions?: ReactNode;
  layout?: "stacked" | "inline" | "split";
  className?: string;
}

/** Composes existing Input, Tabs, Select and Button controls without owning filtering. */
export function CollectionToolbar({
  search,
  filters,
  actions,
  layout = "stacked",
  className,
}: CollectionToolbarProps) {
  return (
    <div
      className={cx(
        "mu-collection-toolbar",
        `mu-collection-toolbar-${layout}`,
        className,
      )}
    >
      <div className="mu-collection-search">{search}</div>
      {filters && <div className="mu-collection-filters">{filters}</div>}
      {actions && <div className="mu-collection-actions">{actions}</div>}
    </div>
  );
}

export interface CatalogCardProps {
  title: string;
  description?: string | undefined;
  icon: ReactNode;
  badge?: ReactNode;
  preview?: { src: string; alt: string };
  metadata?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  onOpen(): void;
  className?: string;
}

/** A catalog entry with independent detail and action targets, never nested buttons. */
export function CatalogCard({
  title,
  description,
  icon,
  badge,
  preview,
  metadata,
  action,
  children,
  onOpen,
  className,
}: CatalogCardProps) {
  return (
    <Card className={cx("mu-catalog-card", className)}>
      <button
        type="button"
        className="mu-catalog-card-open"
        onClick={onOpen}
        aria-label={title}
      >
        {preview && (
          <img
            className="mu-catalog-card-preview"
            src={preview.src}
            alt={preview.alt}
            loading="lazy"
          />
        )}
        <CardHeader>
          <span className="mu-catalog-card-icon" aria-hidden="true">
            {icon}
          </span>
          <CardTitle>{title}</CardTitle>
          {badge && <span className="mu-catalog-card-badge">{badge}</span>}
        </CardHeader>
        {description && <CardDescription>{description}</CardDescription>}
      </button>
      {children}
      <CardFooter>
        <span className="mu-catalog-card-metadata">{metadata}</span>
        {action}
      </CardFooter>
    </Card>
  );
}
