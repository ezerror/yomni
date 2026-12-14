"use client";
import type { ReactNode } from "react";
import { Check } from "lucide-react";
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
