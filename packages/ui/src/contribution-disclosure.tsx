import { Fragment, useId, useState, type ReactNode } from "react";
import { ChevronDown } from "./icons.js";
import { Button } from "./primitives.js";

/** Leave a few contributions in place and give the rest a bounded list. */
export function ContributionDisclosure<Item extends { id: string }>({
  items,
  visibleCount,
  render,
  moreLabel,
  lessLabel,
}: {
  items: readonly Item[];
  visibleCount: number;
  render: (item: Item) => ReactNode;
  moreLabel: (count: number) => string;
  lessLabel: string;
}) {
  const id = useId();
  const [view, setView] = useState<"closed" | "open" | "opened">("closed");
  const extra = items.slice(visibleCount);
  const open = view === "open";
  const row = (item: Item) => <Fragment key={item.id}>{render(item)}</Fragment>;
  return (
    <>
      {items.slice(0, visibleCount).map(row)}
      {extra.length > 0 && (
        <div className="yomni-contribution-disclosure">
          <Button
            variant="ghost"
            size="small"
            className="yomni-contribution-disclosure-trigger"
            aria-expanded={open}
            aria-controls={id}
            onClick={() => setView(open ? "opened" : "open")}
          >
            <ChevronDown size={14} aria-hidden />
            {open ? lessLabel : moreLabel(extra.length)}
          </Button>
          <div id={id} className="yomni-contribution-disclosure-list" hidden={!open}>
            {view !== "closed" && extra.map(row)}
          </div>
        </div>
      )}
    </>
  );
}
