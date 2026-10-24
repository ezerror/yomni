"use client";
import {
  forwardRef,
  Children,
  createContext,
  useContext,
  isValidElement,
  type CSSProperties,
  type HTMLAttributes,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import { Check, ChevronRight, MoreHorizontal } from "./icons.js";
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
  /** Preferred submenu width in CSS pixels; the viewport remains the upper bound. */
  submenuWidth?: number;
  separatorBefore?: boolean;
  danger?: boolean;
  disabled?: boolean;
}
function MenuIcon({ icon }: { icon: unknown }) {
  const Icon = icon as ComponentType<{ size?: number }>;
  return <Icon size={16} />;
}
const MenuIconColumn = createContext(false);
function hasMenuIcons(children: ReactNode): boolean {
  return Children.toArray(children).some((child) => {
    if (
      !isValidElement<{
        icon?: ReactNode;
        children?: ReactNode;
        items?: readonly MenuItem[];
      }>(child)
    )
      return false;
    if (child.type === MenuPanel || child.type === MenuSurface) return false;
    if (child.type === MenuAction) return child.props.icon != null;
    if (child.type === MenuItems)
      return !!child.props.items?.some((item) => item.icon != null);
    return hasMenuIcons(child.props.children);
  });
}
function useMenuIcons(
  panel: { current: HTMLDivElement | null },
  children: ReactNode,
): boolean {
  const [icons, setIcons] = useState(() => hasMenuIcons(children));
  useLayoutEffect(() => {
    const node = panel.current;
    if (!node) return;
    const measure = () =>
      setIcons(
        Array.from(node.querySelectorAll('[data-menu-icon="true"]')).some(
          (icon) => icon.closest(".mu-menu-panel,.mu-menu-submenu") === node,
        ),
      );
    measure();
    const observer = new MutationObserver(measure);
    observer.observe(node, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-menu-icon"],
    });
    return () => observer.disconnect();
  }, [children]);
  return icons;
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
  const panel = useRef<HTMLDivElement>(null);
  const icons = useMenuIcons(panel, children);
  return (
    <div
      ref={panel}
      style={
        {
          "--mu-menu-icon-display": icons ? "inline-flex" : "none",
        } as CSSProperties
      }
      className={cx("mu-menu-panel", className)}
      inert={!present}
      aria-hidden={!present || undefined}
      role={present ? "menu" : undefined}
      aria-label={label}
    >
      <MenuIconColumn.Provider value={icons}>
        {children}
      </MenuIconColumn.Provider>
    </div>
  );
}
function MenuIconSlot({ children }: { children?: ReactNode }) {
  return (
    <span
      className="mu-menu-icon-slot"
      data-menu-icon={
        Children.toArray(children).length > 0 ? "true" : undefined
      }
      aria-hidden="true"
      style={{
        display: "var(--mu-menu-icon-display, inline-flex)",
        alignItems: "center",
        justifyContent: "center",
        flex: "0 0 16px",
        width: 16,
        minWidth: 16,
        maxWidth: 16,
        height: 16,
      }}
    >
      {children}
    </span>
  );
}
export function MenuAction({
  children,
  icon,
  shortcut,
  trailing,
  danger,
  disabled,
  onSelect,
  hasPopup,
  expanded,
}: {
  children: ReactNode;
  icon?: ReactNode;
  shortcut?: string;
  trailing?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  onSelect?: () => void;
  hasPopup?: "menu" | undefined;
  expanded?: boolean | undefined;
}) {
  return (
    <div className="mu-menu-entry">
      <button
        type="button"
        role="menuitem"
        aria-haspopup={hasPopup}
        aria-expanded={expanded}
        disabled={disabled}
        className={cx("mu-menu-item", danger && "mu-menu-item-danger")}
        onClick={onSelect}
      >
        <MenuIconSlot>{icon}</MenuIconSlot>
        <span>{children}</span>
        {shortcut && <kbd>{shortcut}</kbd>}
        {trailing}
      </button>
    </div>
  );
}
function Submenu({
  label,
  children,
  scrollable = true,
  width,
}: {
  label: string;
  children: ReactNode;
  scrollable?: boolean;
  width?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const icons = useMenuIcons(ref, children);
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
      style={
        {
          "--mu-menu-icon-display": icons ? "inline-flex" : "none",
          ...position,
          overflow: scrollable ? "auto" : "visible",
          ...(width !== undefined
            ? {
                width: Math.max(160, width),
                minWidth: 0,
                boxSizing: "border-box",
              }
            : {}),
        } as CSSProperties
      }
    >
      <MenuIconColumn.Provider value={icons}>
        {children}
      </MenuIconColumn.Provider>
    </div>
  );
}

export function MenuItems({
  items,
  close,
  onBack,
  autoFocus = false,
}: {
  items: readonly MenuItem[];
  close: () => void;
  onBack?: () => void;
  autoFocus?: boolean;
}) {
  const inheritedIcons = useContext(MenuIconColumn);
  const [submenu, setSubmenu] = useState<string | null>(null);
  const entries = useRef(new Map<string, HTMLDivElement>());
  const [keyboardOpen, setKeyboardOpen] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (autoFocus)
      entries.current
        .values()
        .next()
        .value?.querySelector<HTMLButtonElement>("button")
        ?.focus({ preventScroll: true });
  }, [autoFocus]);
  return (
    <MenuIconColumn.Provider
      value={inheritedIcons || items.some((item) => item.icon != null)}
    >
      {items.map((item, index) => (
        <div
          className="mu-menu-entry"
          ref={(node) => {
            if (node) entries.current.set(item.label, node);
            else entries.current.delete(item.label);
          }}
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
            aria-expanded={item.children ? submenu === item.label : undefined}
            disabled={item.disabled}
            className={cx("mu-menu-item", item.danger && "mu-menu-item-danger")}
            onKeyDown={(event) => {
              if (event.key === "ArrowRight" && item.children) {
                event.preventDefault();
                setSubmenu(item.label);
                setKeyboardOpen(item.label);
              }
              if (event.key === "ArrowLeft") {
                event.preventDefault();
                setSubmenu(null);
                onBack?.();
              }
            }}
            onClick={() => {
              if (item.children)
                setSubmenu(submenu === item.label ? null : item.label);
              else {
                close();
                item.onSelect?.();
              }
            }}
          >
            <MenuIconSlot>
              {item.icon != null ? <MenuIcon icon={item.icon} /> : null}
            </MenuIconSlot>
            <span>{item.label}</span>
            {item.shortcut && <kbd>{item.shortcut}</kbd>}
            {item.checked && <Check size={15} />}
            {item.children && <ChevronRight size={14} />}
          </button>
          {item.children && submenu === item.label && (
            <Submenu
              label={item.label}
              width={item.submenuWidth}
              scrollable={!item.children.some((child) => child.children)}
            >
              <MenuItems
                items={item.children}
                close={close}
                autoFocus={keyboardOpen === item.label}
                onBack={() => {
                  setSubmenu(null);
                  entries.current
                    .get(item.label)
                    ?.querySelector<HTMLButtonElement>("button")
                    ?.focus();
                }}
              />
            </Submenu>
          )}
        </div>
      ))}
    </MenuIconColumn.Provider>
  );
}

export function Menu({
  children,
  triggerContent,
  header,
  items,
  label = "More actions",
  className,
  onOpenChange,
  popupPlacement,
  popupAlign,
}: {
  children?: ReactNode;
  triggerContent?: ReactNode;
  header?: ReactNode | ((close: () => void) => ReactNode);
  items: readonly MenuItem[];
  label?: string;
  className?: string;
  onOpenChange?: (open: boolean) => void;
  popupPlacement?: "above-start";
  popupAlign?: "start" | "end";
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [origin, setOrigin] = useState<"context" | "dropdown">("dropdown");
  const [anchor, setAnchor] = useState<
    HTMLElement | { x: number; y: number } | null
  >(null);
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
        {triggerContent ?? <MoreHorizontal size={17} />}
      </button>
      <PopoverMorph
        className={"mu-menu-popover mu-menu-" + origin}
        open={open}
        onOpenChange={changeOpen}
        anchor={anchor}
        placement={popupPlacement}
        align={popupAlign}
      >
        <MenuPanel label={label}>
          {typeof header === "function"
            ? header(() => changeOpen(false))
            : header}
          <MenuItems items={items} close={() => changeOpen(false)} />
        </MenuPanel>
      </PopoverMorph>
    </div>
  );
}
