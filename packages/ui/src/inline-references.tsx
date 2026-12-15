"use client";
import type { ReactNode } from "react";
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
  return (
    <Tooltip
      variant="preview"
      align="start"
      delay={240}
      content={
        <span className="yomni-inline-preview">
          <strong>
            {icon}
            <span>{label}</span>
          </strong>
          {detail && <span>{detail}</span>}
          <span className="yomni-inline-preview-footer">
            {(status || summary) && (
              <span data-ready={!status}>{status ?? summary}</span>
            )}
            <span>
              {action.label} <ArrowUpRight size={13} aria-hidden />
            </span>
          </span>
        </span>
      }
    >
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
        onClick={(event) => {
          event.stopPropagation();
          action.run();
        }}
      >
        {text}
      </button>
    </Tooltip>
  );
}
