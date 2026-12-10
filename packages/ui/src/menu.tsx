"use client";
import {
  forwardRef,
  Children,
  createContext,
  useContext,
  isValidElement,
  useId,
  type CSSProperties,
  type HTMLAttributes,
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
  type RefObject,
} from "react";
import { Check, ChevronRight, MoreHorizontal } from "./icons.js";
import { useIsPresent } from "motion/react";
import { PopoverMorph } from "./popover-morph.js";
import { cx } from "./provider.js";
import { hasTextLabel } from "./tooltip.js";

const MENU_SAFE_LIMIT = 350;
const MENU_SAFE_CHECK = 40;
const menuMovementKeys = ["ArrowDown", "ArrowUp", "Home", "End"];
type Point = { x: number; y: number };
function inTriangle(p: Point, a: Point, b: Point, c: Point): boolean {
  const cross = (p1: Point, p2: Point, p3: Point) =>
    (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y);
  const values = [cross(p, a, b), cross(p, b, c), cross(p, c, a)];
  return !(
    values.some((value) => value < 0) && values.some((value) => value > 0)
  );
}

function menuNavigation(event: React.KeyboardEvent<HTMLDivElement>) {
  if (!menuMovementKeys.includes(event.key)) return;
  const target = event.target as HTMLElement;
  if (!target.matches('[role="menuitem"], [role="menuitemradio"]')) return;
  const menu = target.closest('[role="menu"]');
  if (!menu || menu !== event.currentTarget) return;
  const buttons = Array.from(
    menu.querySelectorAll<HTMLButtonElement>(
      ':is([role="menuitem"], [role="menuitemradio"]):not(:disabled)',
    ),
  ).filter((button) => button.closest('[role="menu"]') === menu);
  if (!buttons.length) return;
  const index = buttons.indexOf(target as HTMLButtonElement);
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? buttons.length - 1
        : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) %
          buttons.length;
  event.preventDefault();
  buttons[next]?.focus();
}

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
        "yomni-menu-popover",
        "yomni-menu-" + variant,
        "yomni-menu-surface",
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
  role?: "menuitemradio";
  label: string;
  description?: string | undefined;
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
          (icon) => icon.closest(".yomni-menu-panel,.yomni-menu-submenu") === node,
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
          "--yomni-menu-icon-display": icons ? "inline-flex" : "none",
        } as CSSProperties
      }
      className={cx("yomni-menu-panel", className)}
      inert={!present}
      aria-hidden={!present || undefined}
      role={present ? "menu" : undefined}
      aria-label={label}
      onKeyDown={menuNavigation}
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
      className="yomni-menu-icon-slot"
      data-menu-icon={
        Children.toArray(children).length > 0 ? "true" : undefined
      }
      aria-hidden="true"
      style={{
        display: "var(--yomni-menu-icon-display, inline-flex)",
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
    <div className="yomni-menu-entry">
      <button
        type="button"
        role="menuitem"
        aria-haspopup={hasPopup}
        aria-expanded={expanded}
        disabled={disabled}
        className={cx("yomni-menu-item", danger && "yomni-menu-item-danger")}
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
  onEnter,
}: {
  label: string;
  children: ReactNode;
  scrollable?: boolean;
  width?: number;
  onEnter?: () => void;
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
      className="yomni-menu-submenu"
      role="menu"
      aria-label={label}
      onKeyDown={menuNavigation}
      onPointerEnter={onEnter}
      style={
        {
          "--yomni-menu-icon-display": icons ? "inline-flex" : "none",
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
  const descriptionId = useId();
  const inheritedIcons = useContext(MenuIconColumn);
  const [submenu, setSubmenu] = useState<string | null>(null);
  const entries = useRef(new Map<string, HTMLDivElement>());
  const [keyboardOpen, setKeyboardOpen] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const pointer = useRef<Point | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => {
    const move = (event: PointerEvent) => {
      pointer.current = { x: event.clientX, y: event.clientY };
    };
    window.addEventListener("pointermove", move);
    return () => {
      window.removeEventListener("pointermove", move);
      cancel();
    };
  }, []);
  const hover = (item: MenuItem, apex: Point | null, current: Point) => {
    cancel();
    if (item.disabled) return;
    pointer.current = current;
    const started = Date.now();
    const protectedPath = () => {
      const parent = submenu ? entries.current.get(submenu) : undefined;
      const child = parent?.querySelector<HTMLElement>(
        ":scope > .yomni-menu-submenu",
      );
      if (!parent || !child || !apex) return false;
      const bounds = parent.getBoundingClientRect(),
        childBounds = child.getBoundingClientRect();
      const point = pointer.current ?? current;
      const right = childBounds.left >= bounds.left + bounds.width / 2;
      const edge = right ? childBounds.left : childBounds.right;
      const zoneWidth = Math.min(90, Math.max(56, bounds.width * 0.43));
      return (
        (right ? current.x > apex.x : current.x < apex.x) &&
        (right
          ? point.x >= bounds.right - zoneWidth
          : point.x <= bounds.left + zoneWidth) &&
        inTriangle(
          point,
          apex,
          { x: edge, y: childBounds.top },
          { x: edge, y: childBounds.bottom },
        )
      );
    };
    const check = () => {
      if (protectedPath() && Date.now() - started < MENU_SAFE_LIMIT) {
        timer.current = setTimeout(check, MENU_SAFE_CHECK);
      } else {
        setHovered(item.label);
        setKeyboardOpen(null);
        setSubmenu(item.children ? item.label : null);
        timer.current = null;
      }
    };
    check();
  };
  useLayoutEffect(() => {
    if (!autoFocus) return;
    const frame = requestAnimationFrame(() => {
      Array.from(entries.current.values())
        .find((entry) =>
          entry.querySelector<HTMLButtonElement>("button:not(:disabled)"),
        )
        ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
        ?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [autoFocus]);
  return (
    <MenuIconColumn.Provider
      value={inheritedIcons || items.some((item) => item.icon != null)}
    >
      {items.map((item, index) => (
        <div
          className="yomni-menu-entry"
          ref={(node) => {
            if (node) entries.current.set(item.label, node);
            else entries.current.delete(item.label);
          }}
          key={`${item.label}-${index}`}
          onPointerEnter={(event) => {
            if (event.pointerType === "touch") return;
            const entry = event.currentTarget;
            if (
              item.role === "menuitemradio" &&
              !item.disabled &&
              entry.parentElement?.contains(entry.ownerDocument.activeElement)
            )
              entry.querySelector<HTMLButtonElement>(":scope > button")?.focus({
                preventScroll: true,
              });
            hover(item, pointer.current, {
              x: event.clientX,
              y: event.clientY,
            });
          }}
          onPointerLeave={() => {
            cancel();
            setHovered(null);
          }}
        >
          {item.separatorBefore && (
            <div className="yomni-menu-separator" role="separator" />
          )}
          <button
            type="button"
            role={item.role ?? "menuitem"}
            aria-label={item.description ? item.label : undefined}
            aria-describedby={
              item.description ? `${descriptionId}-${index}` : undefined
            }
            aria-checked={
              item.role === "menuitemradio" ? Boolean(item.checked) : undefined
            }
            aria-haspopup={item.children ? "menu" : undefined}
            aria-expanded={item.children ? submenu === item.label : undefined}
            disabled={item.disabled}
            className={cx("yomni-menu-item", item.danger && "yomni-menu-item-danger")}
            data-menu-managed="true"
            data-menu-hovered={hovered === item.label || undefined}
            onKeyDown={(event) => {
              if (item.role === "menuitemradio" && menuMovementKeys.includes(event.key)) {
                cancel();
                setHovered(null);
              }
              if (event.key === "ArrowRight" && item.children) {
                cancel();
                event.preventDefault();
                setSubmenu(item.label);
                setKeyboardOpen(item.label);
              }
              if (event.key === "ArrowLeft") {
                event.preventDefault();
                event.stopPropagation();
                cancel();
                setSubmenu(null);
                onBack?.();
              }
            }}
            onClick={(event) => {
              cancel();
              if (item.children) {
                setKeyboardOpen(event.detail === 0 ? item.label : null);
                setSubmenu(submenu === item.label ? null : item.label);
              } else {
                close();
                item.onSelect?.();
              }
            }}
          >
            <MenuIconSlot>
              {item.icon != null ? <MenuIcon icon={item.icon} /> : null}
            </MenuIconSlot>
            <span className={item.description ? "yomni-menu-item-copy" : undefined}>
              {item.label}
              {item.description && (
                <span
                  className="yomni-menu-item-description"
                  id={`${descriptionId}-${index}`}
                >
                  {item.description}
                </span>
              )}
            </span>
            {item.shortcut && <kbd>{item.shortcut}</kbd>}
            {item.checked && <Check size={15} />}
            {item.children && <ChevronRight size={14} />}
          </button>
          {item.children && submenu === item.label && (
            <Submenu
              label={item.label}
              width={item.submenuWidth}
              onEnter={cancel}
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
  triggerRef,
  header,
  items,
  label = "More actions",
  className,
  onOpenChange,
  popupPlacement,
  popupAlign,
  popupClassName,
  size = "default",
  contextOnly = false,
  disabled = false,
}: {
  children?: ReactNode;
  triggerContent?: ReactNode;
    /** Expose the persistent trigger for focus restoration after a menu action. */
  triggerRef?: RefObject<HTMLButtonElement | null>;
  header?: ReactNode | ((close: () => void) => ReactNode);
  items: readonly MenuItem[];
  label?: string;
  className?: string;
  onOpenChange?: (open: boolean) => void;
  popupPlacement?: "above-start" | "right-end";
  popupAlign?: "start" | "end";
  popupClassName?: string;
  size?: "default" | "compact";
  /** Reuse the same portal, keyboard navigation and theme for blank-space menus. */
  contextOnly?: boolean;
  disabled?: boolean;
}) {
  const internalTrigger = useRef<HTMLButtonElement>(null);
  const trigger = triggerRef ?? internalTrigger;
  const contextTrigger = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [keyboardTrigger, setKeyboardTrigger] = useState(false);
  const [origin, setOrigin] = useState<"context" | "dropdown">("dropdown");
  const [anchor, setAnchor] = useState<
    HTMLElement | { x: number; y: number } | null
  >(null);
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next && origin === "context" && keyboardTrigger)
      contextTrigger.current?.focus({ preventScroll: true });
    onOpenChange?.(next);
  };
  return (
    <div
      className={cx(
        "yomni-menu-host",
        !children && !contextOnly && "yomni-menu-standalone",
        className,
      )}
      tabIndex={contextOnly ? 0 : undefined}
      onKeyDown={(event) => {
        if (
          !disabled &&
          (event.key === "ContextMenu" ||
            (event.shiftKey && event.key === "F10"))
        ) {
          if (event.defaultPrevented) return;
          event.preventDefault();
          event.stopPropagation();
          const rect = (event.target as HTMLElement).getBoundingClientRect();
          contextTrigger.current = event.target as HTMLElement;
          setOrigin("context");
          setKeyboardTrigger(true);
          setAnchor({ x: rect.left + 16, y: rect.top + 16 });
          changeOpen(true);
        }
        if (event.key === "Escape" && open && !event.defaultPrevented) {
          event.preventDefault();
          event.stopPropagation();
          changeOpen(false);
          if (origin === "dropdown") trigger.current?.focus();
        }
      }}
      onContextMenu={(event) => {
        if (event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        if (disabled) return;
        setOrigin("context");
        setKeyboardTrigger(false);
        setAnchor({ x: event.clientX, y: event.clientY });
        changeOpen(true);
      }}
    >
      {children}
      {!contextOnly && (
        <button
          ref={trigger}
          type="button"
          className="yomni-menu-trigger"
          data-icon-only={!hasTextLabel(triggerContent) || undefined}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={disabled}
          onClick={(event) => {
            event.stopPropagation();
            setOrigin("dropdown");
            setKeyboardTrigger(event.detail === 0);
            setAnchor(trigger.current);
            changeOpen(!open);
          }}
        >
          {triggerContent ?? <MoreHorizontal size={17} />}
        </button>
      )}
      <PopoverMorph
        className={cx(
          "yomni-menu-popover",
          "yomni-menu-" + origin,
          size === "compact" && "yomni-menu-compact",
          popupClassName,
        )}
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
          <MenuItems
            items={items}
            close={() => changeOpen(false)}
            autoFocus={keyboardTrigger}
          />
        </MenuPanel>
      </PopoverMorph>
    </div>
  );
}
