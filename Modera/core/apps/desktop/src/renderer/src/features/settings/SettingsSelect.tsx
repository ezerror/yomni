import type { ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";
import { useEffect, useLayoutEffect, useId, useRef, useState } from "react";

export interface SettingsSelectOption {
  readonly value: string;
  readonly label: string;
  readonly icon?: ReactNode;
}

export function SettingsSelect({
  value,
  options,
  onChange,
  ariaLabel,
  width = "medium",
  disabled = false,
}: {
  readonly value: string;
  readonly options: readonly SettingsSelectOption[];
  readonly onChange: (value: string) => void;
  readonly ariaLabel?: string;
  readonly disabled?: boolean;
  readonly width?: "small" | "medium" | "wide" | "fill";
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const selected =
    options.find((option) => option.value === value) ?? options[0];
  useEffect(() => {
    const close = (event: PointerEvent): void => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, []);
  useLayoutEffect(() => {
    if (!open || !menu.current || !trigger.current) return;
    const popup = menu.current;
    // The top layer keeps options visible inside scrolling cards and modal dialogs.
    popup.showPopover();
    const position = () => {
      const anchor = trigger.current!.getBoundingClientRect();
      popup.style.minWidth = `${Math.min(anchor.width, innerWidth - 24)}px`;
      const bounds = popup.getBoundingClientRect();
      popup.style.left = `${Math.max(12, Math.min(anchor.right - bounds.width, innerWidth - bounds.width - 12))}px`;
      popup.style.top = `${Math.max(12, anchor.bottom + bounds.height + 6 <= innerHeight - 12 ? anchor.bottom + 6 : anchor.top - bounds.height - 6)}px`;
    };
    position();
    popup
      .querySelector<HTMLButtonElement>('[aria-selected="true"]')
      ?.focus({ preventScroll: true });
    window.addEventListener("resize", position);
    const positionOnScroll = (event: Event) => {
      if (!popup.contains(event.target as Node)) position();
    };
    window.addEventListener("scroll", positionOnScroll, true);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", positionOnScroll, true);
    };
  }, [open]);
  return (
    <div className={`settings-select-control ${width}`} ref={root}>
      <button
        type="button"
        className="settings-select-trigger"
        ref={trigger}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
          }
        }}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="settings-select-label">{selected?.icon}{selected?.label ?? value}</span>
        <ChevronDown size={15} />
      </button>
      {open && (
        <div
          className="settings-select-menu"
          role="listbox"
          id={menuId}
          aria-label={ariaLabel}
          ref={menu}
          popover="manual"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
              trigger.current?.focus({ preventScroll: true });
            } else if (event.key === "Tab") {
              setOpen(false);
              trigger.current?.focus({ preventScroll: true });
            } else if (
              ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)
            ) {
              event.preventDefault();
              const items = [
                ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
                  "button",
                ),
              ];
              const index = items.indexOf(
                document.activeElement as HTMLButtonElement,
              );
              const next =
                event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? items.length - 1
                    : (index +
                        (event.key === "ArrowDown" ? 1 : -1) +
                        items.length) %
                      items.length;
              items[next]?.focus({ preventScroll: true });
              items[next]?.scrollIntoView({ block: "nearest" });
            }
          }}
        >
          {options.map((option) => (
            <button
              type="button"
              role="option"
              aria-selected={option.value === value}
              key={option.value}
              onClick={(event) => {
                // A surrounding field label must not forward this click back to
                // the trigger after the selected option unmounts.
                event.preventDefault();
                event.stopPropagation();
                onChange(option.value);
                setOpen(false);
                trigger.current?.focus({ preventScroll: true });
              }}
            >
              <span className="settings-select-label">{option.icon}{option.label}</span>
              {option.value === value && <Check size={15} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
