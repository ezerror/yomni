"use client";
import type { ReactNode } from "react";
import { Button } from "./primitives.js";
import { ChevronRight, SlidersHorizontal } from "./icons.js";
import { Tooltip } from "./tooltip.js";
import { cx } from "./provider.js";

/** A small hanging identity card. Identity data and navigation stay with its consumer. */
export function IdentityBadge({
  name,
  portrait,
  brand = "Yomni",
  action,
  className,
}: {
  name: string;
  portrait: ReactNode;
  brand?: string;
  action?: { label: string; onSelect(): void };
  className?: string;
}) {
  return (
    <section className={cx("mu-identity-badge", className)} aria-label={name}>
      <span className="mu-identity-badge-lanyard" aria-hidden="true" />
      <span className="mu-identity-badge-clip" aria-hidden="true" />
      <div className="mu-identity-badge-holder">
        <div className="mu-identity-badge-card">
          <div className="mu-identity-badge-face">
            <div className="mu-identity-badge-portrait" aria-hidden="true">
              {portrait}
            </div>
            <div className="mu-identity-badge-copy">
              <span className="mu-identity-badge-brand" aria-hidden="true">
                {brand}
              </span>
              <Tooltip content={name}>
                <strong>{name}</strong>
              </Tooltip>
            </div>
          </div>
          {action && (
            <Button
              className="mu-identity-badge-action"
              variant="quiet"
              onClick={action.onSelect}
            >
              <SlidersHorizontal size={13} />
              <span>{action.label}</span>
              <ChevronRight size={13} />
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
