"use client";
import { useId, useState, type ReactNode } from "react";
import { HoverCard } from "radix-ui";
import { useUi } from "./provider.js";
import { Tooltip } from "./tooltip.js";
import { ArrowUpRight, Check } from "lucide-react";
import { Button } from "./primitives.js";

/** A compact group in the add menu, shared by all inline reference sources. */
export function InlineReferenceList({
  title,
  rows,
  disabled,
}: {
  title: string;
  rows: readonly {
    key: string;
    label: string;
    icon: ReactNode;
    detail: string;
    selected: boolean;
    onSelect: () => void;
  }[];
  disabled: boolean;
}) {
  if (!rows.length) return null;
  return (
    <section className="yomni-inline-choices" aria-label={title}>
      <div>{title}</div>
      {rows.map((item) => (
        <Button
          type="button"
          variant="ghost"
          key={item.key}
          aria-label={item.label}
          disabled={disabled}
          aria-pressed={item.selected}
          onClick={item.onSelect}
        >
          {item.icon}
          <span>{item.label}</span>
          <small>{item.detail}</small>
          {item.selected && <Check size={14} aria-hidden />}
        </Button>
      ))}
    </section>
  );
}

/** Non-editable inline node. Keep the editor selection when following a reference. */
export function InlineReferenceLink({
  children,
  icon,
  label,
  status,
  summary,
  detail,
  action,
}: {
  children: string;
  icon: ReactNode;
  label: string;
  status?: string | undefined;
  summary?: string | undefined;
  detail?: string | undefined;
  action?: { label: string; run: () => void } | undefined;
}) {
  const { portal, motion } = useUi();
  const [open, setOpen] = useState(false);
  const id = useId();
  const text = (
    <>
      {icon}
      <span>{children}</span>
    </>
  );
  if (!action)
    return (
      <Tooltip content={status ?? label}>
        <span
          className="yomni-inline-content"
          data-unavailable={status ? true : undefined}
        >
          {text}
        </span>
      </Tooltip>
    );
  function navigate(event: React.MouseEvent) {
    event.stopPropagation();
    setOpen(false);
    action?.run();
  }
  return (
    <HoverCard.Root
      open={open}
      onOpenChange={setOpen}
      openDelay={240}
      closeDelay={160}
    >
      <HoverCard.Trigger asChild aria-describedby={open ? id : undefined}>
        <button
          className="yomni-inline-content"
          type="button"
          data-unavailable={status ? true : undefined}
          aria-label={label + " · " + action.label}
          onMouseDown={(event) => event.preventDefault()}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ")
              event.stopPropagation();
          }}
          onClick={navigate}
        >
          {text}
        </button>
      </HoverCard.Trigger>
      <HoverCard.Portal container={portal}>
        <HoverCard.Content
          className="yomni-link-preview yomni-inline-preview"
          data-motion={motion}
          side="top"
          align="start"
          alignOffset={-12}
          collisionPadding={12}
          sideOffset={10}
          onEscapeKeyDown={() => setOpen(false)}
        >
          <span className="yomni-inline-preview-mark" aria-hidden="true">
            {icon}
          </span>
          <div className="yomni-inline-preview-copy" id={id}>
            <strong>{label}</strong>
            {(status || summary) && (
              <span data-ready={!status}>{status ?? summary}</span>
            )}
          </div>
          <Tooltip content={action.label}>
            <Button
              type="button"
              variant="quiet"
              size="small"
              className="yomni-inline-preview-open"
              aria-label={action.label}
              onMouseDown={(event) => event.preventDefault()}
              onClick={navigate}
            >
              <ArrowUpRight size={15} aria-hidden />
            </Button>
          </Tooltip>
          {detail && (
            <div className="yomni-inline-preview-detail">{detail}</div>
          )}
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  );
}
