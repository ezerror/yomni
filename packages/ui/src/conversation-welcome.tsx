"use client";
import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { Tide } from "./workspace-motion.js";
import { Button } from "./primitives.js";
import { Check, ChevronDown } from "./icons.js";
import { MenuAction, MenuPanel, MenuSurface } from "./menu.js";
import { PopoverMorph } from "./popover-morph.js";
import { cx } from "./provider.js";

/** Slots stay ordinary React nodes; product data and plugin routing live in consumers. */
export function ConversationWelcome({
  icon,
  brand,
  title,
  context,
  hero,
  body,
  className,
}: {
  icon: ReactNode;
  brand?: ReactNode;
  title?: ReactNode;
  context?: ReactNode;
  hero?: ReactNode;
  body?: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cx("yomni-chat-empty yomni-conversation-welcome", className)}
    >
      {hero ?? <ConversationWelcomeIdentity icon={icon} brand={brand} />}
      {title != null && title !== "" && <h2>{title}</h2>}
      {context && <div className="yomni-welcome-context">{context}</div>}
      {body && <div className="yomni-welcome-body">{body}</div>}
    </section>
  );
}
/** Shared identity wrapper also used while a contributed hero is loading. */
export function ConversationWelcomeIdentity({
  icon,
  brand,
}: {
  icon: ReactNode;
  brand?: ReactNode;
}) {
  return (
    <span className="yomni-workspace-identity">
      <Tide live />
      {brand != null ? (
        <span className="yomni-welcome-brand">{brand}</span>
      ) : (
        <span className="yomni-chat-empty-icon">{icon}</span>
      )}
    </span>
  );
}
export interface InlineChoiceOption {
  value: string;
  label: string;
  group?: string | undefined;
  icon?: ReactNode;
  disabled?: boolean;
}
export function InlineChoiceTrigger({
  label,
  children,
  open,
  disabled,
  onOpenChange,
  buttonRef,
  popup = "menu",
  variant = "inline",
  icon,
  className,
}: {
  label: string;
  children: ReactNode;
  open: boolean;
  disabled?: boolean | undefined;
  onOpenChange(open: boolean): void;
  buttonRef?: Ref<HTMLButtonElement>;
  popup?: "menu" | "dialog";
  variant?: "inline" | "compact";
  icon?: ReactNode;
  className?: string | undefined;
}) {
  return (
    <Button
      ref={buttonRef}
      variant="quiet"
      className={cx("yomni-inline-choice", className)}
      data-variant={variant}
      aria-label={label}
      aria-haspopup={popup}
      aria-expanded={open}
      disabled={disabled}
      onClick={() => onOpenChange(!open)}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          onOpenChange(true);
        }
      }}
    >
      {icon && (
        <span className="yomni-inline-choice-icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <span className="yomni-inline-choice-label">{children}</span>
      <ChevronDown size={14} />
    </Button>
  );
}
/** Compact sentence control with grouped options, a themed portal and keyboard navigation. */
export function InlineChoice({
  label,
  value,
  options,
  onChange,
  actions = [],
  disabled,
  loading,
  placeholder = "选择",
  error,
  variant = "inline",
  icon,
}: {
  label: string;
  value?: string | undefined;
  options: readonly InlineChoiceOption[];
  onChange(value: string): void;
  actions?: readonly { label: string; onSelect(): void }[];
  disabled?: boolean;
  loading?: boolean;
  placeholder?: string;
  error?: string;
  variant?: "inline" | "compact";
  icon?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const selected = options.find((option) => option.value === value);
  useEffect(() => {
    if (open)
      requestAnimationFrame(() =>
        menu.current
          ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
          ?.focus(),
      );
  }, [open]);
  const close = () => {
    setOpen(false);
    anchor.current?.focus();
  };
  return (
    <>
      <InlineChoiceTrigger
        buttonRef={anchor}
        label={label}
        open={open}
        disabled={disabled || loading}
        onOpenChange={setOpen}
        variant={variant}
        icon={variant === "compact" ? (selected?.icon ?? icon) : undefined}
      >
        {loading ? "…" : (selected?.label ?? placeholder)}
      </InlineChoiceTrigger>
      <PopoverMorph
        anchor={anchor.current}
        open={open}
        onOpenChange={setOpen}
        align="start"
        className={cx(
          "yomni-inline-choice-popover yomni-menu-popover yomni-menu-dropdown",
          variant === "compact" && "yomni-inline-choice-compact-popover",
        )}
      >
        <div
          ref={menu}
          className="yomni-inline-choice-content"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              close();
              return;
            }
            const buttons = [
              ...(menu.current?.querySelectorAll<HTMLButtonElement>(
                "button:not(:disabled)",
              ) ?? []),
            ];
            const index = buttons.indexOf(
              document.activeElement as HTMLButtonElement,
            );
            const next =
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? buttons.length - 1
                  : event.key === "ArrowDown"
                    ? (index + 1) % buttons.length
                    : event.key === "ArrowUp"
                      ? (index - 1 + buttons.length) % buttons.length
                      : -1;
            if (next >= 0) {
              event.preventDefault();
              buttons[next]?.focus();
            }
          }}
        >
          <MenuSurface>
            <MenuPanel label={label}>
              {error && (
                <p className="yomni-inline-choice-error" role="alert">
                  {error}
                </p>
              )}
              {options.map((option, index) => (
                <div key={option.value}>
                  {option.group &&
                    option.group !== options[index - 1]?.group && (
                      <div className="yomni-inline-choice-group">
                        {option.group}
                      </div>
                    )}
                  <MenuAction
                    icon={option.icon}
                    disabled={option.disabled}
                    trailing={
                      option.value === value ? (
                        <Check size={14} aria-label="已选择" />
                      ) : undefined
                    }
                    onSelect={() => {
                      onChange(option.value);
                      close();
                    }}
                  >
                    {option.label}
                  </MenuAction>
                </div>
              ))}
              {actions.length > 0 && (
                <div className="yomni-inline-choice-actions">
                  {actions.map((action) => (
                    <MenuAction
                      key={action.label}
                      onSelect={() => {
                        close();
                        action.onSelect();
                      }}
                    >
                      {action.label}
                    </MenuAction>
                  ))}
                </div>
              )}
            </MenuPanel>
          </MenuSurface>
        </div>
      </PopoverMorph>
    </>
  );
}
