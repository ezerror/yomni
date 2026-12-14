"use client";
import {
  Fragment,
  useId,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEventHandler,
  type ReactNode,
} from "react";

import { Check, ChevronDown, Search, X } from "./icons.js";
import { cx, useUi } from "./provider.js";
import { Tooltip } from "./tooltip.js";

interface SearchProps {
  label: string;
  value: string;
  onChange: (text: string) => void;
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
  disabled?: boolean;
  autoFocus?: boolean;
  className?: string;
}
export function StudioSearch({
  label,
  value,
  onChange,
  onKeyDown,
  disabled,
  autoFocus,
  className,
}: SearchProps) {
  const input = useRef<HTMLInputElement>(null);
  const { locale } = useUi();
  return (
    <div
      className={cx("studio-search", className)}
      onClick={() => input.current?.focus()}
    >
      <Search size={14} strokeWidth={1.75} />
      <input
        ref={input}
        type="search"
        aria-label={label}
        value={value}
        placeholder={label}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        autoFocus={autoFocus}
      />
      {value && !disabled && (
        <button
          type="button"
          aria-label={locale === "en" ? "Clear search" : "清空搜索"}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onChange("")}
        >
          <X size={14} strokeWidth={1.75} />
        </button>
      )}
    </div>
  );
}

type Option = {
  value: string;
  label: string;
  disabled?: boolean | undefined;
  group?: { id: string; name: string; icon: ReactNode };
  status?: string | undefined;
};
interface PickProps {
  label: string;
  options: readonly Option[];
  value: string;
  mark?: ReactNode;
  searchLabel?: string;
  disabled?: boolean;
  className?: string;
  onValueChange: (value: string) => void;
}

/** Compact Studio selector. A native popover preserves the settings theme, dialog focus and subpixel placement. */
export function StudioPick({
  label,
  options,
  value,
  mark,
  searchLabel,
  disabled,
  className,
  onValueChange,
}: PickProps) {
  const { locale } = useUi();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(value);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const current = options.find((o) => o.value === value);
  const visible = !open
    ? []
    : options.filter((o) =>
        (o.label + " " + (o.group?.name ?? ""))
          .toLowerCase()
          .includes(query.toLowerCase()),
      );
  const enabled = visible.filter((o) => !o.disabled);
  const selected = enabled.find((o) => o.value === active) ?? enabled[0];
  function place() {
    const el = menu.current,
      anchor = trigger.current;
    if (!el || !anchor) return;
    const view = anchor.ownerDocument.defaultView;
    if (!view) return;
    const r = anchor.getBoundingClientRect();
    const h = view.innerHeight - r.bottom - 14;
    const up = h < Math.min(315, options.length * 32 + 20) && r.y > h;
    const width = Math.min(
      view.innerWidth - 24,
      options.reduce(
        (w, o) => Math.max(w, o.label.length * 8 + 51),
        Math.max(r.width, searchLabel ? 275 : 156),
      ),
    );
    Object.assign(el.style, {
      width: width + "px",
      maxHeight: Math.min(348, up ? r.y - 16 : h) + "px",
      left:
        Math.max(12, Math.min(r.right - width, view.innerWidth - width - 12)) +
        "px",
      top: up ? "auto" : r.bottom + 5 + "px",
      bottom: up ? view.innerHeight - r.y + 5 + "px" : "auto",
    });
  }
  function close() {
    menu.current?.hidePopover();
    trigger.current?.focus({ preventScroll: true });
  }
  useEffect(() => {
    const el = menu.current,
      view = el?.ownerDocument.defaultView;
    if (!open || !el || !view) return;
    const dismiss = (event: Event) => {
      if (!event.composedPath().includes(el)) el.hidePopover();
    };
    view.addEventListener("resize", dismiss);
    view.addEventListener("scroll", dismiss, true);
    return () => {
      view.removeEventListener("resize", dismiss);
      view.removeEventListener("scroll", dismiss, true);
    };
  }, [open]);
  useLayoutEffect(() => {
    if (open)
      menu.current
        ?.querySelector('[data-active="true"]')
        ?.scrollIntoView({ block: "nearest" });
  }, [open, selected?.value, query]);
  function choose(o?: Option) {
    if (!o || o.disabled) return;
    close();
    onValueChange(o.value);
  }
  return (
    <>
      <button
        type="button"
        ref={trigger}
        className={cx("studio-pick", className)}
        disabled={disabled}
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        aria-haspopup="listbox"
        popoverTarget={id}
        onClick={() => {
          if (!open) {
            setQuery("");
            setActive(value);
            place();
          }
        }}
      >
        {mark}
        <span>{current?.label ?? (locale === "en" ? "Select" : "选择")}</span>
        <ChevronDown size={16} strokeWidth={1.75} />
      </button>
      <div
        popover="auto"
        className="studio-pop"
        id={id}
        ref={menu}
        tabIndex={-1}
        onToggle={(e) => {
          const show = e.currentTarget.matches(":popover-open");
          setOpen(show);
          if (show)
            (e.currentTarget.querySelector("input") ?? e.currentTarget).focus({
              preventScroll: true,
            });
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Tab" || e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            close();
          }
          if (e.key === "Enter") {
            e.preventDefault();
            choose(selected);
          }
          if (["ArrowDown", "ArrowUp"].includes(e.key) && enabled.length) {
            e.preventDefault();
            const i = selected ? enabled.indexOf(selected) : -1;
            const next =
              enabled[
                (i + (e.key === "ArrowDown" ? 1 : -1) + enabled.length) %
                  enabled.length
              ];
            if (next) setActive(next.value);
          }
        }}
      >
        {searchLabel && (
          <StudioSearch
            label={searchLabel}
            value={query}
            onChange={(q) => {
              setQuery(q);
              setActive("");
            }}
          />
        )}
        <div
          role="listbox"
          aria-label={label}
          aria-activedescendant={
            selected ? id + "-" + visible.indexOf(selected) : undefined
          }
        >
          {visible.map((o, i) => (
            <Fragment key={o.value}>
              {o.group && o.group.id !== visible[i - 1]?.group?.id && (
                <small>
                  {o.group.icon}
                  {o.group.name}
                </small>
              )}
              <button
                type="button"
                role="option"
                id={id + "-" + i}
                tabIndex={-1}
                aria-selected={o.value === value}
                data-active={selected === o}
                disabled={o.disabled}
                onMouseMove={() => {
                  if (!o.disabled) setActive(o.value);
                }}
                onClick={() => choose(o)}
              >
                <span>{o.label}</span>
                {o.status && <em>{o.status}</em>}
                {value === o.value && <Check size={16} strokeWidth={1.75} />}
              </button>
            </Fragment>
          ))}
          {open && !visible.length && (
            <small>{locale === "en" ? "No matches" : "无匹配模型"}</small>
          )}
        </div>
      </div>
    </>
  );
}

export function StudioEffort({
  label,
  value,
  options,
  disabled,
  onValueChange,
}: Pick<
  PickProps,
  "label" | "value" | "options" | "disabled" | "onValueChange"
>) {
  const selected = options.findIndex((o) => o.value === value);
  return (
    <div className="studio-effort" role="group" aria-label={label}>
      <b>{options[selected]?.label ?? "—"}</b>
      {options.map((o, i) => (
        <Tooltip key={o.value} content={o.label} delay={480}>
          <button
            type="button"
            aria-label={o.label}
            aria-pressed={i === selected}
            data-filled={i <= selected}
            disabled={disabled || o.disabled}
            onClick={() => onValueChange(o.value)}
          >
            <i style={{ height: 4 + 3 * i }} />
          </button>
        </Tooltip>
      ))}
    </div>
  );
}
