"use client";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { cx } from "./provider.js";

/** One content baseline for management navigation and its page body. */
export function ManagementHeader({
  title,
  navigation,
  actions,
  className,
  contentClassName,
}: {
  title: string;
  navigation?: ReactNode;
  actions?: ReactNode;
  className?: string;
  contentClassName?: string;
}) {
  return (
    <header className={cx("yomni-management-header", className)}>
      <div className={cx("yomni-management-header-content", contentClassName)}>
        <h1>{title}</h1>
        {navigation}
        {actions && (
          <div className="yomni-management-header-actions">{actions}</div>
        )}
      </div>
    </header>
  );
}

export function ManagementWorkspace({
  title,
  navigation,
  actions,
  children,
  className,
  variant = "workbench",
  width = "contained",
}: {
  title: string;
  navigation?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  variant?: "workbench" | "collection" | "canvas";
  width?: "contained" | "full";
}) {
  if (variant === "collection")
    return (
      <div
        className={cx(
          "yomni-management-workspace",
          "yomni-management-collection",
          width === "full" && "yomni-management-full",
          className,
        )}
      >
        <div className="yomni-management-content">
          <ManagementHeader title={title} actions={actions} />
          {navigation}
          {children}
        </div>
      </div>
    );
  return (
    <div
      className={cx(
        "yomni-management-workspace",
        variant === "canvas" && "yomni-management-canvas",
        width === "full" && "yomni-management-full",
        className,
      )}
    >
      <ManagementHeader
        title={title}
        navigation={navigation}
        actions={actions}
      />
      <div className="yomni-management-content">{children}</div>
    </div>
  );
}

/** A selected item becomes a separate view when the collection's container narrows. */
export function CollectionDetailLayout({
  list,
  detail,
  className,
}: {
  list: ReactNode;
  detail?: ReactNode;
  className?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const hasDetail = !!detail;
  useLayoutEffect(() => {
    if (!hasDetail) {
      if (opener.current?.isConnected)
        opener.current.focus({ preventScroll: true });
      opener.current = null;
      return;
    }
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      root.current
        ?.querySelector(".yomni-collection-detail-list")
        ?.contains(active)
    ) {
      opener.current = active;
      const back = root.current.querySelector<HTMLElement>(
        ".yomni-collection-detail-back",
      );
      if (back?.getClientRects().length) back.focus({ preventScroll: true });
    }
  }, [hasDetail]);
  return (
    <div ref={root} className={cx("yomni-collection-detail-layout", className)}>
      <div
        className={cx("yomni-collection-detail-body", !!detail && "has-detail")}
      >
        <div className="yomni-collection-detail-list">{list}</div>
        {detail && <div className="yomni-collection-detail-pane">{detail}</div>}
      </div>
    </div>
  );
}

/** Short fields share a row; full-width fields remain outside this group. */
export function DialogFormGrid({ children }: { children: ReactNode }) {
  return <div className="yomni-dialog-form-grid">{children}</div>;
}

/** A scope selector paired with the collection search or detail back action. */
export function CollectionScope({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="yomni-collection-scope">
      <span>{label}</span>
      {children}
    </div>
  );
}
