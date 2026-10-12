import { Tooltip } from "./tooltip.js";
("use client");
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useState,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import {
  AnimatePresence,
  motion,
  useIsPresent,
  type HTMLMotionProps,
} from "motion/react";
import { PanelLeft, SelectedIconProvider } from "./icons.js";
import { cx } from "./provider.js";
import { useUiMotion } from "./provider.js";

type SidebarContextValue = {
  open: boolean;
  toggle: () => void;
  layoutId: string;
  reduced: boolean;
};
const SidebarContext = createContext<SidebarContextValue | null>(null);
function useSidebar() {
  const context = useContext(SidebarContext);
  if (!context)
    throw new Error(
      "AnimatedSidebar components require AnimatedSidebarProvider",
    );
  return context;
}

export interface AnimatedSidebarProviderProps extends HTMLAttributes<HTMLDivElement> {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}
export function AnimatedSidebarProvider({
  open,
  defaultOpen = true,
  onOpenChange,
  className,
  children,
  ...props
}: AnimatedSidebarProviderProps) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const expanded = open ?? internalOpen;
  const { reduced } = useUiMotion();
  const layoutId = useId();
  const setOpen = useCallback(
    (next: boolean) => {
      if (open === undefined) setInternalOpen(next);
      onOpenChange?.(next);
    },
    [onOpenChange, open],
  );
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "b" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        setOpen(!expanded);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded, setOpen]);
  return (
    <SidebarContext.Provider
      value={{
        open: expanded,
        toggle: () => setOpen(!expanded),
        layoutId,
        reduced,
      }}
    >
      <div
        {...props}
        className={cx("mu-animated-sidebar-provider", className)}
        data-sidebar-state={expanded ? "expanded" : "collapsed"}
      >
        {children}
      </div>
    </SidebarContext.Provider>
  );
}
export function AnimatedSidebar({
  children,
  className,
  ...props
}: HTMLMotionProps<"aside">) {
  const { open, reduced } = useSidebar();
  const animation = useUiMotion();
  return (
    <motion.aside
      {...props}
      className={cx("mu-animated-sidebar", className)}
      initial={false}
      animate={{ width: open ? 256 : 66 }}
      transition={reduced ? { duration: 0 } : animation.spring(380, 35, 0.75)}
    >
      {children}
    </motion.aside>
  );
}
export function AnimatedSidebarContent({
  children,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...props} className={cx("mu-animated-sidebar-content", className)}>
      {children}
    </div>
  );
}
export function AnimatedSidebarHeader({
  children,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...props} className={cx("mu-animated-sidebar-header", className)}>
      {children}
    </div>
  );
}
export function AnimatedSidebarFooter({
  children,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...props} className={cx("mu-animated-sidebar-footer", className)}>
      {children}
    </div>
  );
}
export function AnimatedSidebarGroup({
  label,
  actions,
  collapsible = false,
  defaultOpen = true,
  unread = false,
  children,
  className,
}: {
  unread?: boolean;
  label: string;
  actions?: ReactNode;
  collapsible?: boolean;
  defaultOpen?: boolean;
  children: ReactNode;
  className?: string;
}) {
  const { open, reduced } = useSidebar();
  const animation = useUiMotion();
  const [expanded, setExpanded] = useState(defaultOpen);
  return (
    <div
      className={cx("mu-animated-sidebar-group", className)}
      data-unread-collapsed={(!expanded && unread) || undefined}
    >
      {open && (
        <div className="mu-animated-sidebar-group-heading">
          {collapsible ? (
            <button
              type="button"
              className="mu-animated-sidebar-group-label"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {label}
              <span aria-hidden="true">{expanded ? "⌄" : "›"}</span>
            </button>
          ) : (
            <span className="mu-animated-sidebar-group-label">{label}</span>
          )}
          {actions && (
            <div className="mu-animated-sidebar-group-actions">{actions}</div>
          )}
        </div>
      )}
      <AnimatePresence initial={false}>
        {(expanded || !open) && (
          <motion.div
            className="mu-animated-sidebar-group-items"
            initial={reduced ? false : { height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={
              reduced ? { height: 0, opacity: 0 } : { height: 0, opacity: 0 }
            }
            transition={{ duration: animation.duration(0.19) }}
          >
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
export function AnimatedSidebarInset({
  children,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...props} className={cx("mu-animated-sidebar-inset", className)}>
      {children}
    </div>
  );
}
export interface AnimatedSidebarItemProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: ReactNode;
  active?: boolean;
  badge?: ReactNode;
  children: ReactNode;
}
export function AnimatedSidebarItem({
  icon,
  active,
  badge,
  children,
  className,
  title,
  ...props
}: AnimatedSidebarItemProps) {
  const { open, layoutId, reduced } = useSidebar();
  const animation = useUiMotion();
  const button = (
    <button
      {...props}
      type="button"
      aria-label={
        props["aria-label"] ??
        (!open && typeof children === "string" ? children : undefined)
      }
      aria-current={active ? "page" : undefined}
      className={cx("mu-animated-sidebar-item", className)}
    >
      {active && (
        <motion.span
          layoutId={layoutId}
          className="mu-animated-sidebar-active"
          transition={reduced ? { duration: 0 } : animation.spring(460, 38, 1)}
        />
      )}
      <span className="mu-animated-sidebar-item-icon" aria-hidden="true">
        <SelectedIconProvider active={!!active}>{icon}</SelectedIconProvider>
      </span>
      <AnimatePresence initial={false}>
        {open && (
          <motion.span
            className="mu-animated-sidebar-item-label"
            initial={reduced ? false : { opacity: 0, x: animation.offset(-8) }}
            animate={{ opacity: 1, x: 0 }}
            exit={
              reduced
                ? { opacity: 0, x: animation.offset(-8) }
                : { opacity: 0, x: animation.offset(-8) }
            }
            transition={{ duration: animation.duration(0.16) }}
          >
            {children}
          </motion.span>
        )}
      </AnimatePresence>
      {open && badge && (
        <span className="mu-animated-sidebar-item-badge">{badge}</span>
      )}
    </button>
  );
  return open ? (
    button
  ) : (
    <Tooltip content={title ?? children}>{button}</Tooltip>
  );
}
export function AnimatedSidebarTrigger({
  children,
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  const { toggle, open } = useSidebar();
  return (
    <button
      {...props}
      type="button"
      className={cx("mu-animated-sidebar-trigger", className)}
      aria-label={
        props["aria-label"] ?? (open ? "Collapse sidebar" : "Expand sidebar")
      }
      aria-expanded={open}
      onClick={(event) => {
        props.onClick?.(event);
        if (!event.defaultPrevented) toggle();
      }}
    >
      {children ?? <PanelLeft size={18} />}
    </button>
  );
}

function SidebarRevealBody({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const present = useIsPresent();
  const animation = useUiMotion();
  const { reduced } = useSidebar();
  return (
    <motion.div
      className={className}
      inert={!present}
      aria-hidden={!present || undefined}
      initial={reduced ? false : { height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={{ duration: reduced ? 0 : animation.duration(0.18) }}
      style={{ overflow: "hidden" }}
    >
      {children}
    </motion.div>
  );
}
export function SidebarReveal({
  open,
  children,
  className,
}: {
  open: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <AnimatePresence initial={false}>
      {open && (
        <SidebarRevealBody className={className}>{children}</SidebarRevealBody>
      )}
    </AnimatePresence>
  );
}
