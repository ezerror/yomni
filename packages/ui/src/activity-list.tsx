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
  if (!items.length) return <div className="yomni-activity-empty">{empty}</div>;
  return (
    <div className="yomni-activity-list">
      {items.map((item) => {
        const open = expanded.has(item.id);
        const content = (
          <>
            <span
              className={`yomni-activity-icon yomni-activity-${item.tone ?? "neutral"}`}
            >
              {item.icon}
            </span>
            <span className="yomni-activity-copy">
              <span className="yomni-activity-title">{item.title}</span>
              {item.description && (
                <span className="yomni-activity-description">
                  {item.description}
                </span>
              )}
            </span>
            {item.time && <span className="yomni-activity-time">{item.time}</span>}
            {item.details && (
              <ChevronRight
                size={14}
                className={
                  open ? "yomni-activity-chevron is-open" : "yomni-activity-chevron"
                }
              />
            )}
          </>
        );
        return (
          <div className="yomni-activity-record" key={item.id}>
            {item.details ? (
              <Button
                variant="quiet"
                className="yomni-activity-row"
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
              <div className="yomni-activity-row">{content}</div>
            )}
            {open && item.details && (
              <div className="yomni-activity-details">{item.details}</div>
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
    <section className="yomni-activity-section">
      <header className="yomni-activity-heading">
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
