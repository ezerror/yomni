import { Tooltip } from "./tooltip.js";
import { Input } from "./primitives.js";
("use client");
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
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

export interface AnimatedSidebarProviderProps
  extends HTMLAttributes<HTMLDivElement> {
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
        className={cx("yomni-animated-sidebar-provider", className)}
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
      className={cx("yomni-animated-sidebar", className)}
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
    <div {...props} className={cx("yomni-animated-sidebar-content", className)}>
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
    <div {...props} className={cx("yomni-animated-sidebar-header", className)}>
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
    <div {...props} className={cx("yomni-animated-sidebar-footer", className)}>
      {children}
    </div>
  );
}
export function AnimatedSidebarGroup({
  label,
  labelContent,
  actions,
  collapsible = false,
  defaultOpen = true,
  unread = false,
  children,
  className,
}: {
  unread?: boolean;
  label: string;
  labelContent?: ReactNode;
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
      className={cx("yomni-animated-sidebar-group", className)}
      data-unread-collapsed={(!expanded && unread) || undefined}
    >
      {open && (label || labelContent || actions) && (
        <div className="yomni-animated-sidebar-group-heading">
          {collapsible ? (
            <button
              type="button"
              className="yomni-animated-sidebar-group-label"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {labelContent ?? label}
              {!labelContent && <span aria-hidden="true">{expanded ? "⌄" : "›"}</span>}
            </button>
          ) : (
            <div className="yomni-animated-sidebar-group-label">
              {labelContent ?? label}
            </div>
          )}
          {actions && (
            <div className="yomni-animated-sidebar-group-actions">{actions}</div>
          )}
        </div>
      )}
      <AnimatePresence initial={false}>
        {(expanded || !open) && (
          <motion.div
            className="yomni-animated-sidebar-group-items"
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
export interface ReorderableSidebarItem {
  id: string;
  label: string;
  icon: ReactNode;
}

/** Inline naming shared by sidebar owners; persistence belongs to the caller. */
export function SidebarNameEditor({
  label,
  value,
  onChange,
  onSubmit,
  onCancel,
}: {
  label: string;
  value: string;
  onChange(value: string): void;
  onSubmit(): void;
  onCancel(): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      input.current?.scrollIntoView({ block: "nearest" });
      input.current?.focus({ preventScroll: true });
      input.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  useEffect(() => {
    // Dialog libraries handle Escape in document capture. Consume it at the
    // owning window first so canceling an inline edit keeps its dialog open.
    const view = input.current?.ownerDocument.defaultView;
    const cancel = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.isComposing ||
        !input.current ||
        !event.composedPath().includes(input.current)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      if (!finished.current) {
        finished.current = true;
        onCancel();
      }
    };
    view?.addEventListener("keydown", cancel, true);
    return () => view?.removeEventListener("keydown", cancel, true);
  }, [onCancel]);
  const finish = (cancel: boolean) => {
    if (finished.current) return;
    finished.current = true;
    if (cancel) onCancel();
    else onSubmit();
  };
  return (
    <>
      <style>{`
      .yomni-sidebar-name-editor.yomni-field { width:100%; min-width:0; gap:0; }
      .yomni-sidebar-name-editor .yomni-input { min-height:26px; height:26px; padding:3px 6px; font-size:12px; letter-spacing:normal; text-transform:none; }
      .yomni-animated-sidebar-group-label:has(.yomni-sidebar-name-editor) { padding-block:0; }
    `}</style>
      <Input
        ref={input}
        className="yomni-sidebar-name-editor"
        label={label}
        hideLabel
        value={value}
        onChange={onChange}
        onBlur={() => finish(!value.trim())}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            finish(true);
          } else if (event.key === "Enter") {
            event.preventDefault();
            event.stopPropagation();
            if (value.trim()) finish(false);
          }
        }}
      />
    </>
  );
}
export interface ReorderableSidebarGroup {
  id: string;
  label: string;
  items: readonly ReorderableSidebarItem[];
}

/** Controlled presentation only; the owning feature persists order and grouping. */
export function ReorderableSidebarGroups({
  groups,
  activeId,
  onSelect,
  onMove,
  groupActions,
  groupLabel,
}: {
  groups: readonly ReorderableSidebarGroup[];
  activeId?: string | undefined;
  onSelect(id: string): void;
  onMove(id: string, groupId: string, beforeId?: string): void;
  groupActions?: ((group: ReorderableSidebarGroup) => ReactNode) | undefined;
  groupLabel?: ((group: ReorderableSidebarGroup) => ReactNode) | undefined;
}) {
  const root = useRef<HTMLDivElement>(null);
  const dragged = useRef<string | null>(null);
  const [target, setTarget] = useState<{
    group: string;
    before?: string;
  } | null>(null);
  const finish = () => {
    dragged.current = null;
    setTarget(null);
  };
  const move = (id: string, group: string, before?: string) => {
    onMove(id, group, before);
    requestAnimationFrame(() => {
      Array.from(
        root.current?.querySelectorAll<HTMLButtonElement>(
          "[data-sidebar-item]",
        ) ?? [],
      )
        .find((element) => element.dataset.sidebarItem === id)
        ?.focus({ preventScroll: true });
    });
  };
  return (
    <div ref={root} className="yomni-reorderable-sidebar-groups">
      <style>{`
      .yomni-reorderable-sidebar-items { min-height: 20px; }
      .yomni-reorderable-sidebar-row, .yomni-reorderable-sidebar-groups [data-sidebar-group] { position: relative; }
      .yomni-reorderable-sidebar-groups [data-drop-before]::before,
      .yomni-reorderable-sidebar-groups [data-drop-end]::after {
        content: ""; position: absolute; z-index: 1; height: 2px;
        background: var(--yomni-muted); pointer-events: none; inset-inline: 8px;
      }
      .yomni-reorderable-sidebar-groups [data-drop-before]::before { top: 0; }
      .yomni-reorderable-sidebar-groups [data-drop-end]::after { bottom: 0; }
    `}</style>
      {groups.map((group, groupIndex) => (
        <div
          key={group.id}
          data-sidebar-group={group.id}
          data-drop-end={
            (target?.group === group.id && target.before === undefined) ||
            undefined
          }
          onDragOver={(event) => {
            if (!dragged.current) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            setTarget({ group: group.id });
          }}
          onDrop={(event) => {
            if (!dragged.current) return;
            event.preventDefault();
            event.stopPropagation();
            onMove(dragged.current, group.id);
            finish();
          }}
        >
          <AnimatedSidebarGroup
            label={group.label}
            labelContent={groupLabel?.(group)}
            actions={groupActions?.(group)}
          >
            <div className="yomni-reorderable-sidebar-items">
              {group.items.map((item, index) => (
                <div
                  key={item.id}
                  className="yomni-reorderable-sidebar-row"
                  data-drop-before={
                    (target?.group === group.id && target.before === item.id) ||
                    undefined
                  }
                  onDragOver={(event) => {
                    if (!dragged.current) return;
                    event.preventDefault();
                    event.stopPropagation();
                    event.dataTransfer.dropEffect = "move";
                    const bounds = event.currentTarget.getBoundingClientRect();
                    const before =
                      event.clientY < bounds.top + bounds.height / 2
                        ? item.id
                        : group.items[index + 1]?.id;
                    setTarget({
                      group: group.id,
                      ...(before ? { before } : {}),
                    });
                  }}
                  onDrop={(event) => {
                    if (!dragged.current) return;
                    event.preventDefault();
                    event.stopPropagation();
                    const bounds = event.currentTarget.getBoundingClientRect();
                    const before =
                      event.clientY < bounds.top + bounds.height / 2
                        ? item.id
                        : group.items[index + 1]?.id;
                    onMove(dragged.current, group.id, before);
                    finish();
                  }}
                >
                  <AnimatedSidebarItem
                    icon={item.icon}
                    active={item.id === activeId}
                    data-sidebar-item={item.id}
                    draggable
                    onDragStart={(event) => {
                      dragged.current = item.id;
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData("text/plain", item.id);
                    }}
                    onDragEnd={finish}
                    onClick={() => onSelect(item.id)}
                    onKeyDown={(event) => {
                      if (!event.altKey) return;
                      if (event.key === "ArrowUp" && index > 0) {
                        event.preventDefault();
                        move(item.id, group.id, group.items[index - 1]!.id);
                      } else if (
                        event.key === "ArrowDown" &&
                        index < group.items.length - 1
                      ) {
                        event.preventDefault();
                        move(item.id, group.id, group.items[index + 2]?.id);
                      } else if (event.key === "ArrowLeft" && groupIndex > 0) {
                        event.preventDefault();
                        move(item.id, groups[groupIndex - 1]!.id);
                      } else if (
                        event.key === "ArrowRight" &&
                        groupIndex < groups.length - 1
                      ) {
                        event.preventDefault();
                        move(item.id, groups[groupIndex + 1]!.id);
                      }
                    }}
                  >
                    {item.label}
                  </AnimatedSidebarItem>
                </div>
              ))}
            </div>
          </AnimatedSidebarGroup>
        </div>
      ))}
    </div>
  );
}

export function AnimatedSidebarInset({
  children,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...props} className={cx("yomni-animated-sidebar-inset", className)}>
      {children}
    </div>
  );
}
export interface AnimatedSidebarItemProps
  extends ButtonHTMLAttributes<HTMLButtonElement> {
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
        (typeof children === "string" ? children : undefined)
      }
      aria-current={active ? "page" : undefined}
      className={cx("yomni-animated-sidebar-item", className)}
    >
      {active && (
        <motion.span
          layoutId={layoutId}
          className="yomni-animated-sidebar-active"
          transition={reduced ? { duration: 0 } : animation.spring(460, 38, 1)}
        />
      )}
      <span className="yomni-animated-sidebar-item-icon" aria-hidden="true">
        <SelectedIconProvider active={!!active}>{icon}</SelectedIconProvider>
      </span>
      <AnimatePresence initial={false}>
        {open && (
          <motion.span
            className="yomni-animated-sidebar-item-label"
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
        <span className="yomni-animated-sidebar-item-badge">{badge}</span>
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
      className={cx("yomni-animated-sidebar-trigger", className)}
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
  const { reduced } = animation;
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
