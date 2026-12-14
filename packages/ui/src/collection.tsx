"use client";
import { useState, type ReactNode } from "react";
import { ArrowUpRight } from "./icons.js";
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
  layout?: "stacked" | "inline" | "split" | "workbench";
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
        "yomni-collection-toolbar",
        `yomni-collection-toolbar-${layout}`,
        className,
      )}
    >
      <div className="yomni-collection-search">{search}</div>
      {filters && <div className="yomni-collection-filters">{filters}</div>}
      {actions && <div className="yomni-collection-actions">{actions}</div>}
    </div>
  );
}

export interface CatalogCardProps {
  id?: string;
  title: string;
  description?: string | undefined;
  icon: ReactNode;
  badge?: ReactNode;
  preview?: { src: string; alt: string };
  /** Full-width media in gallery view. Row view uses the smaller icon instead. */
  cover?: ReactNode;
  byline?: ReactNode;
  layout?: "cover" | "row" | "tile";
  metadata?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  onOpen(): void;
  className?: string;
  density?: "default" | "compact";
}

/** Market artwork remains optional and falls back without shifting the card. */
export function CatalogIcon({
  src,
  fallback,
}: {
  src?: string | undefined;
  fallback: ReactNode;
}) {
  const [failed, setFailed] = useState<string>();
  return src && src !== failed ? (
    <img
      className="yomni-catalog-art"
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(src)}
    />
  ) : (
    <>{fallback}</>
  );
}

/** A catalog entry with independent detail and action targets, never nested buttons. */
export function CatalogCard({
  id,
  title,
  description,
  icon,
  badge,
  preview,
  cover,
  byline,
  layout,
  metadata,
  action,
  children,
  onOpen,
  className,
  density = "default",
}: CatalogCardProps) {
  if (layout === "tile")
    return (
      <article
        id={id}
        className={cx("atlas-tile", className)}
        data-layout="tile"
      >
        <button
          type="button"
          className="yomni-catalog-card-open"
          onClick={onOpen}
          aria-label={title}
        >
          <i aria-hidden className="yomni-catalog-card-icon">
            {icon}
          </i>
          <b>{title}</b>
          <ArrowUpRight size={15} />
          <span>{description || byline}</span>
        </button>
        <div>
          <div className="yomni-catalog-card-metadata">
            {metadata}
            {badge}
          </div>
          {action}
        </div>
        {children}
      </article>
    );
  if (layout)
    return (
      <Card
        id={id}
        className={cx("yomni-catalog-card", "yomni-catalog-entry", className)}
        data-layout={layout}
      >
        <button
          type="button"
          className="yomni-catalog-card-open"
          onClick={onOpen}
          aria-label={title}
        >
          {layout === "cover" ? (
            <span className="yomni-catalog-card-cover" aria-hidden="true">
              {cover ?? icon}
            </span>
          ) : (
            <span className="yomni-catalog-card-icon" aria-hidden="true">
              {icon}
            </span>
          )}
          <span className="yomni-catalog-entry-copy">
            <span className="yomni-card-title">{title}</span>
            {byline && <span className="yomni-catalog-byline">{byline}</span>}
            {description && (
              <span className="yomni-card-description">{description}</span>
            )}
          </span>
        </button>
        <CardFooter>
          <span className="yomni-catalog-card-metadata">{metadata}</span>
          {badge}
          {action}
        </CardFooter>
        {children}
      </Card>
    );
  if (density === "compact")
    return (
      <Card
        id={id}
        className={cx(
          "yomni-catalog-card",
          "yomni-catalog-card-compact",
          className,
        )}
      >
        <button
          type="button"
          className="yomni-catalog-card-open"
          onClick={onOpen}
          aria-label={title}
        >
          <span className="yomni-catalog-card-identity">
            <span className="yomni-catalog-card-icon" aria-hidden="true">
              {icon}
            </span>
            <span className="yomni-catalog-card-copy">
              <CardTitle>{title}</CardTitle>
              {description && <CardDescription>{description}</CardDescription>}
            </span>
          </span>
          {metadata && (
            <span className="yomni-catalog-card-metadata">{metadata}</span>
          )}
        </button>
        {action && <span className="yomni-catalog-card-action">{action}</span>}
        {badge && <span className="yomni-catalog-card-badge">{badge}</span>}
        {children}
      </Card>
    );
  return (
    <Card id={id} className={cx("yomni-catalog-card", className)}>
      <button
        type="button"
        className="yomni-catalog-card-open"
        onClick={onOpen}
        aria-label={title}
      >
        {preview && (
          <img
            className="yomni-catalog-card-preview"
            src={preview.src}
            alt={preview.alt}
            loading="lazy"
          />
        )}
        <CardHeader>
          <span className="yomni-catalog-card-icon" aria-hidden="true">
            {icon}
          </span>
          <CardTitle>{title}</CardTitle>
          {badge && <span className="yomni-catalog-card-badge">{badge}</span>}
        </CardHeader>
        {description && <CardDescription>{description}</CardDescription>}
      </button>
      {children}
      <CardFooter>
        <span className="yomni-catalog-card-metadata">{metadata}</span>
        {action}
      </CardFooter>
    </Card>
  );
}
