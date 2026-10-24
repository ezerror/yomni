import { useState, type ReactNode } from "react";
import { ChevronRight } from "./icons.js";
import { Button } from "./primitives.js";

export interface ActivityListItem {
  id: string;
  title: ReactNode;
  description?: ReactNode;
  time?: ReactNode;
  icon?: ReactNode;
  tone?: "success" | "error" | "neutral";
  details?: ReactNode;
}

/** Compact two-line records. Data, ordering and details remain caller-owned. */
export function ActivityList({
  items,
  empty,
}: {
  items: readonly ActivityListItem[];
  empty?: ReactNode;
}) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  if (!items.length) return <div className="mu-activity-empty">{empty}</div>;
  return (
    <div className="mu-activity-list">
      {items.map((item) => {
        const open = expanded.has(item.id);
        const content = (
          <>
            <span
              className={`mu-activity-icon mu-activity-${item.tone ?? "neutral"}`}
            >
              {item.icon}
            </span>
            <span className="mu-activity-copy">
              <span className="mu-activity-title">{item.title}</span>
              {item.description && (
                <span className="mu-activity-description">
                  {item.description}
                </span>
              )}
            </span>
            {item.time && <span className="mu-activity-time">{item.time}</span>}
            {item.details && (
              <ChevronRight
                size={14}
                className={
                  open ? "mu-activity-chevron is-open" : "mu-activity-chevron"
                }
              />
            )}
          </>
        );
        return (
          <div className="mu-activity-record" key={item.id}>
            {item.details ? (
              <Button
                variant="quiet"
                className="mu-activity-row"
                aria-expanded={open}
                onClick={() =>
                  setExpanded((previous) => {
                    const next = new Set(previous);
                    if (next.has(item.id)) next.delete(item.id);
                    else next.add(item.id);
                    return next;
                  })
                }
              >
                {content}
              </Button>
            ) : (
              <div className="mu-activity-row">{content}</div>
            )}
            {open && item.details && (
              <div className="mu-activity-details">{item.details}</div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function ActivitySection({
  title,
  icon,
  summary,
  children,
}: {
  title: ReactNode;
  icon?: ReactNode;
  summary?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="mu-activity-section">
      <header className="mu-activity-heading">
        <h2>
          {icon}
          {title}
        </h2>
        {summary && <span>{summary}</span>}
      </header>
      {children}
    </section>
  );
}
