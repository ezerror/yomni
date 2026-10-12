"use client";
import {
  forwardRef,
  type HTMLAttributes,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import { Check, ChevronRight, MoreHorizontal } from "lucide-react";
import { useIsPresent } from "motion/react";
import { PopoverMorph } from "./popover-morph.js";
import { cx } from "./provider.js";

export const MenuSurface = forwardRef<
  HTMLDivElement,
  HTMLAttributes<HTMLDivElement> & { variant?: "context" | "dropdown" }
>(function MenuSurface(
  { variant = "dropdown", className, children, ...props },
  ref,
) {
  return (
    <div
      {...props}
      ref={ref}
      className={cx(
        "mu-menu-popover",
        "mu-menu-" + variant,
        "mu-menu-surface",
        className,
      )}
    >
      {children}
    </div>
  );
});

/** `icon` stays package-agnostic so host apps can use their own icon package instance. */
export interface MenuItem {
  checked?: boolean;
  label: string;
  icon?: unknown;
  shortcut?: string;
  onSelect?: () => void;
  children?: readonly MenuItem[];
  separatorBefore?: boolean;
  danger?: boolean;
  disabled?: boolean;
}
function MenuIcon({ icon }: { icon: unknown }) {
  const Icon = icon as ComponentType<{ size?: number }>;
  return <Icon size={16} />;
}
export function MenuPanel({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  const present = useIsPresent();
  return (
    <div
      className={cx("mu-menu-panel", className)}
      inert={!present}
      aria-hidden={!present || undefined}
      role={present ? "menu" : undefined}
      aria-label={label}
    >
      {children}
    </div>
  );
}
export function MenuAction({
  children,
  icon,
  shortcut,
  danger,
  disabled,
  onSelect,
}: {
  children: ReactNode;
  icon?: ReactNode;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect?: () => void;
}) {
  return (
    <div className="mu-menu-entry">
      <button
        type="button"
        role="menuitem"
        disabled={disabled}
        className={cx("mu-menu-item", danger && "mu-menu-item-danger")}
        onClick={onSelect}
      >
        {icon}
        <span>{children}</span>
        {shortcut && <kbd>{shortcut}</kbd>}
      </button>
    </div>
  );
}
function Submenu({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: 0, top: -5 });
  useLayoutEffect(() => {
    const node = ref.current,
      parent = node?.parentElement;
    if (!node || !parent) return;
    const measure = () => {
      const bounds = parent.getBoundingClientRect();
      const width = node.offsetWidth,
        height = node.offsetHeight;
      const preferred =
        bounds.right + 5 + width <= window.innerWidth - 8
          ? parent.offsetWidth + 5
          : -width - 5;
      const left = Math.max(
        8 - bounds.left,
        Math.min(preferred, window.innerWidth - 8 - bounds.left - width),
      );
      const top = Math.max(
        8 - bounds.top,
        Math.min(-5, window.innerHeight - 8 - bounds.top - height),
      );
      setPosition((previous) =>
        previous.left === left && previous.top === top
          ? previous
          : { left, top },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    observer.observe(parent);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  return (
    <div
      ref={ref}
      className="mu-menu-submenu"
      role="menu"
      aria-label={label}
      style={position}
    >
      {children}
    </div>
  );
}

export function Menu({
  children,
  items,
  label = "More actions",
  className,
  onOpenChange,
}: {
  children: ReactNode;
  items: readonly MenuItem[];
  label?: string;
  className?: string;
  onOpenChange?: (open: boolean) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [origin, setOrigin] = useState<"context" | "dropdown">("dropdown");
  const [anchor, setAnchor] = useState<
    HTMLElement | { x: number; y: number } | null
  >(null);
  const [submenu, setSubmenu] = useState<string | null>(null);
  const changeOpen = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };
  return (
    <div
      className={cx("mu-menu-host", className)}
      onContextMenu={(event) => {
        event.preventDefault();
        setOrigin("context");
        setAnchor({ x: event.clientX, y: event.clientY });
        changeOpen(true);
      }}
    >
      {children}
      <button
        ref={trigger}
        type="button"
        className="mu-menu-trigger"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(event) => {
          event.stopPropagation();
          setOrigin("dropdown");
          setAnchor(trigger.current);
          changeOpen(!open);
        }}
      >
        <MoreHorizontal size={17} />
      </button>
      <PopoverMorph
        className={"mu-menu-popover mu-menu-" + origin}
        open={open}
        onOpenChange={changeOpen}
        anchor={anchor}
      >
        <MenuPanel label={label}>
          {items.map((item, index) => (
            <div
              className="mu-menu-entry"
              key={`${item.label}-${index}`}
              onMouseEnter={() => setSubmenu(item.children ? item.label : null)}
            >
              {item.separatorBefore && (
                <div className="mu-menu-separator" role="separator" />
              )}
              <button
                type="button"
                role="menuitem"
                aria-haspopup={item.children ? "menu" : undefined}
                aria-expanded={
                  item.children ? submenu === item.label : undefined
                }
                disabled={item.disabled}
                className={cx(
                  "mu-menu-item",
                  item.danger && "mu-menu-item-danger",
                )}
                onClick={() => {
                  if (item.children)
                    setSubmenu(submenu === item.label ? null : item.label);
                  else {
                    changeOpen(false);
                    item.onSelect?.();
                  }
                }}
              >
                {item.icon != null ? <MenuIcon icon={item.icon} /> : null}
                <span>{item.label}</span>
                {item.shortcut && <kbd>{item.shortcut}</kbd>}
                {item.checked && <Check size={15} />}
                {item.children && <ChevronRight size={14} />}
              </button>
              {item.children && submenu === item.label && (
                <Submenu label={item.label}>
                  {item.children.map((child) => (
                    <button
                      key={child.label}
                      type="button"
                      role="menuitem"
                      disabled={child.disabled}
                      className={cx(
                        "mu-menu-item",
                        child.danger && "mu-menu-item-danger",
                      )}
                      onClick={() => {
                        changeOpen(false);
                        setSubmenu(null);
                        child.onSelect?.();
                      }}
                    >
                      {child.icon != null ? (
                        <MenuIcon icon={child.icon} />
                      ) : null}
                      <span>{child.label}</span>
                      {child.checked && <Check size={15} />}
                    </button>
                  ))}
                </Submenu>
              )}
            </div>
          ))}
        </MenuPanel>
      </PopoverMorph>
    </div>
  );
}
