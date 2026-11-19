"use client";

import {
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
} from "react";
import { ArrowLeft, ChevronRight, LoaderCircle } from "./icons.js";
import { Button } from "./primitives.js";
import { cx } from "./provider.js";
import { Tooltip } from "./tooltip.js";

/** One supplier collection and one detail surface, independent of authentication. */
export function SupplierWorkspace({
  list,
  listHeader,
  listFooter,
  listLabel,
  children,
  detailOpen,
  onBack,
  backLabel,
  className,
}: {
  list: ReactNode;
  listHeader?: ReactNode;
  listFooter?: ReactNode;
  listLabel: string;
  children: ReactNode;
  detailOpen: boolean;
  onBack(): void;
  backLabel: string;
  className?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const previousOpen = useRef(detailOpen);
  useLayoutEffect(() => {
    if (detailOpen && !previousOpen.current) {
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        root.current?.querySelector("nav")?.contains(active)
      ) {
        opener.current = active;
        const back = root.current.querySelector<HTMLButtonElement>(
          ".yomni-supplier-back button",
        );
        if (back?.getClientRects().length) back.focus({ preventScroll: true });
      }
    } else if (
      !detailOpen &&
      previousOpen.current &&
      opener.current?.isConnected
    ) {
      opener.current.focus({ preventScroll: true });
      opener.current = null;
    }
    previousOpen.current = detailOpen;
  }, [detailOpen]);
  return (
    <div
      ref={root}
      className={cx("yomni-supplier-workspace", className)}
      data-detail-open={detailOpen}
    >
      <div className="yomni-supplier-workspace-body">
        <nav className="yomni-supplier-navigation" aria-label={listLabel}>
          {listHeader && (
            <div className="yomni-supplier-list-header">{listHeader}</div>
          )}
          <div className="yomni-supplier-list">{list}</div>
          {listFooter && (
            <div className="yomni-supplier-list-footer">{listFooter}</div>
          )}
        </nav>
        <div className="yomni-supplier-detail">
          <div className="yomni-supplier-back">
            <Button variant="quiet" size="small" onClick={onBack}>
              <ArrowLeft size={14} aria-hidden />
              {backLabel}
            </Button>
          </div>
          <div className="yomni-supplier-detail-scroll">{children}</div>
        </div>
      </div>
    </div>
  );
}

export interface SupplierNavItemProps {
  icon: ReactNode;
  title: string;
  subtitle?: string;
  metadata?: ReactNode;
  status?: "connected" | "disconnected" | "disabled" | "configured";
  statusLabel?: string;
  selected?: boolean;
  disabled?: boolean;
  onClick(): void;
}

/** A selected supplier always opens the same detail surface. */
export function SupplierNavItem({
  icon,
  title,
  subtitle,
  metadata,
  status,
  statusLabel,
  selected,
  disabled,
  onClick,
}: SupplierNavItemProps) {
  return (
    <Button
      className="yomni-supplier-nav-item"
      variant="quiet"
      aria-current={selected ? "true" : undefined}
      disabled={disabled}
      onClick={onClick}
    >
      <span className="yomni-supplier-nav-icon" aria-hidden>
        {icon}
      </span>
      <span className="yomni-supplier-nav-copy">
        <strong>{title}</strong>
        {subtitle && <small>{subtitle}</small>}
      </span>
      {metadata != null && (
        <span className="yomni-supplier-nav-meta">{metadata}</span>
      )}
      {status && (
        <Tooltip content={statusLabel}>
          <span
            className="yomni-supplier-status-dot"
            data-status={status}
            role={statusLabel ? "img" : undefined}
            aria-label={statusLabel}
            aria-hidden={!statusLabel || undefined}
          />
        </Tooltip>
      )}
    </Button>
  );
}

export function SupplierHeader({
  icon,
  title,
  identity,
  plan,
  subtitle,
  status,
  actions,
}: {
  icon: ReactNode;
  title: string;
  identity?: string;
  plan?: string;
  subtitle?: string;
  status?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="yomni-supplier-header">
      <div className="yomni-supplier-identity">
        <span className="yomni-supplier-header-icon" aria-hidden>
          {icon}
        </span>
        <div className="yomni-supplier-header-copy">
          <div className="yomni-supplier-name">
            <h2>{title}</h2>
            {plan && <span className="yomni-supplier-plan">{plan}</span>}
          </div>
          {identity && (
            <span className="yomni-supplier-account">{identity}</span>
          )}
          {subtitle && (
            <span className="yomni-supplier-subtitle">{subtitle}</span>
          )}
        </div>
      </div>
      {(status || actions) && (
        <div className="yomni-supplier-header-actions">
          {status && <span className="yomni-supplier-status">{status}</span>}
          {actions}
        </div>
      )}
    </header>
  );
}

export interface SupplierUsageWindow {
  label: string;
  remainingPercent: number;
  valueLabel?: string;
  resetLabel?: string;
}

/** Values are provider facts; unavailable usage never turns into a zero balance. */
export function SupplierUsage({
  title,
  windows = [],
  balance,
  resetCredits,
  updatedLabel,
  state,
  stateLabel,
  actions,
}: {
  title?: string;
  windows?: readonly SupplierUsageWindow[];
  balance?: { label: string; value: ReactNode };
  resetCredits?: { label: string; value: ReactNode };
  updatedLabel?: string;
  state?: "loading" | "unavailable";
  stateLabel?: string;
  actions?: ReactNode;
}) {
  const validWindows = windows.filter((window) =>
    Number.isFinite(window.remainingPercent),
  );
  if (!validWindows.length && !balance && !resetCredits && !state) return null;
  return (
    <section
      className="yomni-supplier-usage"
      aria-label={title}
      aria-busy={state === "loading" || undefined}
    >
      {(title || actions) && (
        <div className="yomni-supplier-usage-heading">
          {title && <h3>{title}</h3>}
          {actions}
        </div>
      )}
      {stateLabel && (
        <div className="yomni-supplier-usage-state" role="status">
          {state === "loading" && (
            <LoaderCircle size={14} className="yomni-spin" aria-hidden />
          )}
          {stateLabel}
        </div>
      )}
      {validWindows.map((window, index) => {
        const remaining = Math.max(0, Math.min(100, window.remainingPercent));
        return (
          <div
            key={`${window.label}:${index}`}
            className="yomni-supplier-quota-window"
          >
            <span>{window.label}</span>
            <div
              className="yomni-supplier-quota-track"
              role="progressbar"
              aria-label={window.label}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={remaining}
              aria-valuetext={window.valueLabel}
            >
              <span
                style={
                  { "--supplier-remaining": remaining / 100 } as CSSProperties
                }
              />
            </div>
            <strong>{window.valueLabel ?? `${Math.round(remaining)}%`}</strong>
            {window.resetLabel && <small>{window.resetLabel}</small>}
          </div>
        );
      })}
      {(balance || resetCredits) && (
        <dl className="yomni-supplier-usage-facts">
          {balance && (
            <div>
              <dt>{balance.label}</dt>
              <dd>{balance.value}</dd>
            </div>
          )}
          {resetCredits && (
            <div>
              <dt>{resetCredits.label}</dt>
              <dd>{resetCredits.value}</dd>
            </div>
          )}
        </dl>
      )}
      {updatedLabel && (
        <small className="yomni-supplier-usage-updated">{updatedLabel}</small>
      )}
    </section>
  );
}

export function SupplierSection({
  title,
  actions,
  children,
  className,
}: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cx("yomni-supplier-section", className)}>
      <div className="yomni-supplier-section-heading">
        <h3>{title}</h3>
        {actions && <div>{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** The add flow chooses named suppliers, with connection methods as metadata. */
export function SupplierCatalogRow({
  icon,
  title,
  description,
  metadata,
  onClick,
  disabled,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  metadata?: ReactNode;
  onClick(): void;
  disabled?: boolean;
}) {
  return (
    <Button
      className="yomni-supplier-catalog-row"
      variant="quiet"
      disabled={disabled}
      onClick={onClick}
    >
      <span className="yomni-supplier-catalog-icon" aria-hidden>
        {icon}
      </span>
      <span className="yomni-supplier-catalog-copy">
        <strong>{title}</strong>
        {description && <small>{description}</small>}
      </span>
      {metadata && (
        <span className="yomni-supplier-catalog-meta">{metadata}</span>
      )}
      <ChevronRight size={14} aria-hidden />
    </Button>
  );
}
