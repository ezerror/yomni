"use client";
import { SelectedIconProvider } from "./icons.js";
import { Tooltip, hasTextLabel } from "./tooltip.js";

import {
  createContext,
  useContext,
  useId,
  forwardRef,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type HTMLAttributes,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type Ref,
  type RefObject,
  type TextareaHTMLAttributes,
} from "react";
import {
  ArrowUp,
  Paperclip,
  PanelLeft,
  PanelRight,
  Square,
  X,
  Check,
  GitBranch,
  resolveAppIcon,
} from "./icons.js";
import {
  AnimatedSidebar,
  AnimatedSidebarContent,
  AnimatedSidebarProvider,
} from "./animated-sidebar.js";
import { createPortal } from "react-dom";
import { Menu, MenuItems, MenuPanel, type MenuItem } from "./menu.js";
import { PopoverMorph } from "./popover-morph.js";
import { cx, useUi } from "./provider.js";

export interface ChatAttachment {
  id: string;
  name: string;
  size: number;
}
export function ChatAttachments({
  items,
  onRemove,
  removeLabel = "Remove attachment",
  disabled = false,
}: {
  items: readonly ChatAttachment[];
  onRemove?: ((id: string) => void) | undefined;
  removeLabel?: string | ((file: ChatAttachment) => string);
  disabled?: boolean;
}) {
  if (!items.length) return null;
  return (
    <div className="yomni-chat-attachments" role="list">
      {items.map((file) => (
        <span role="listitem" className="yomni-chat-attachment" key={file.id}>
          <Paperclip size={14} aria-hidden="true" />
          <span>
            {file.name} · {Math.ceil(file.size / 1024)} KB
          </span>
          {onRemove && (
            <button
              type="button"
              disabled={disabled}
              aria-label={
                typeof removeLabel === "function"
                  ? removeLabel(file)
                  : `${removeLabel}: ${file.name}`
              }
              onClick={() => onRemove(file.id)}
            >
              <X size={14} />
            </button>
          )}
        </span>
      ))}
    </div>
  );
}

const ChatNavigation = createContext<{
  open: boolean;
  toggle: () => void;
  id: string;
  trigger: RefObject<HTMLButtonElement | null>;
} | null>(null);

export interface ChatAppProps extends HTMLAttributes<HTMLDivElement> {
  sidebar: ReactNode;
  children: ReactNode;
  sidebarWidth?: number;
  sidePanel?: ReactNode;
  variant?: "default" | "workspace";
}
export function ChatApp({
  sidebar,
  sidebarWidth,
  sidePanel,
  variant = "default",
  children,
  className,
  style,
  ...props
}: ChatAppProps) {
  const [navigationOpen, setNavigationOpen] = useState(false);
  const id = useId();
  const navigationTrigger = useRef<HTMLButtonElement>(null);
  const closeNavigation = () => {
    setNavigationOpen(false);
    navigationTrigger.current?.focus();
  };
  const { locale } = useUi();
  return (
    <ChatNavigation.Provider
      value={{
        open: navigationOpen,
        toggle: () => setNavigationOpen((value) => !value),
        id,
        trigger: navigationTrigger,
      }}
    >
      <AnimatedSidebarProvider
        data-variant={variant}
        data-navigation-open={navigationOpen || undefined}
        onKeyDown={(event) => {
          if (event.key === "Escape" && navigationOpen) closeNavigation();
        }}
        className={cx("yomni-chat-app", className)}
        style={
          {
            ...(sidebarWidth === undefined
              ? {}
              : { "--yomni-chat-sidebar-width": `${sidebarWidth}px` }),
            ...style,
          } as CSSProperties
        }
        {...props}
      >
        <div id={id} className="yomni-chat-app-sidebar">
          <button
            type="button"
            className="yomni-chat-navigation-close yomni-chat-toolbar-button"
            aria-label={
              locale === "en" ? "Close conversations" : "关闭会话侧栏"
            }
            onClick={closeNavigation}
          >
            <X size={16} />
          </button>
          {sidebar}
        </div>
        <div className="yomni-chat-app-main">{children}</div>
        {sidePanel && (
          <aside className="yomni-chat-side-panel">{sidePanel}</aside>
        )}
      </AnimatedSidebarProvider>
    </ChatNavigation.Provider>
  );
}
/** Shared desktop sidebar geometry; domain navigation remains with its owner. */
export function ChatSidebar({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <AnimatedSidebar className={cx("yomni-workspace-sidebar", className)}>
      <AnimatedSidebarContent>{children}</AnimatedSidebarContent>
    </AnimatedSidebar>
  );
}
export interface ChatTopbarProps extends HTMLAttributes<HTMLElement> {
  title: string;
  titleIcon?: ReactNode;
  titleAccessory?: ReactNode;
  actions?: ReactNode;
}
export function ChatTopbar({
  title,
  titleIcon,
  titleAccessory,
  actions,
  className,
  ...props
}: ChatTopbarProps) {
  const navigation = useContext(ChatNavigation);
  const { locale } = useUi();
  return (
    <header {...props} className={cx("yomni-chat-topbar", className)}>
      {navigation && (
        <button
          ref={navigation.trigger}
          type="button"
          className="yomni-chat-navigation-toggle yomni-chat-toolbar-button"
          aria-label={locale === "en" ? "Open conversations" : "打开会话侧栏"}
          aria-controls={navigation.id}
          aria-expanded={navigation.open}
          onClick={navigation.toggle}
        >
          <PanelLeft size={16} />
        </button>
      )}
      <div className="yomni-chat-topbar-title">
        {titleIcon}
        <strong>{title}</strong>
        {titleAccessory}
      </div>
      {actions && <div className="yomni-chat-topbar-actions">{actions}</div>}
    </header>
  );
}
export function ChatEmptyState({
  icon,
  title,
  description,
  className,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  className?: string;
}) {
  return (
    <div className={cx("yomni-chat-empty", className)}>
      <span className="yomni-chat-empty-icon">{icon}</span>
      <h2>{title}</h2>
      {description && <p>{description}</p>}
    </div>
  );
}
/** Share the scroll viewport's usable width with its sibling composer. */
export function useChatViewportWidth(
  viewport: RefObject<HTMLElement | null>,
  hostSelector = ".yomni-chat-app-main",
) {
  useLayoutEffect(() => {
    const node = viewport.current;
    const main = node?.closest<HTMLElement>(hostSelector);
    if (!node || !main) return;
    const measure = () =>
      main.style.setProperty(
        "--yomni-chat-stage-width",
        `${node.clientWidth}px`,
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => {
      observer.disconnect();
      main.style.removeProperty("--yomni-chat-stage-width");
    };
  }, [viewport, hostSelector]);
}
export interface ChatStageProps extends HTMLAttributes<HTMLDivElement> {
  /** Follow growing content until the reader scrolls up; resume at the bottom. */
  autoFollow?: boolean;
  /** Reset following when switching conversations. */
  conversationKey?: string | null;
}
export const ChatStage = forwardRef<HTMLDivElement, ChatStageProps>(
  function ChatStage(
    { children, className, autoFollow = false, conversationKey, ...props },
    ref,
  ) {
    const viewport = useRef<HTMLDivElement>(null);
    useImperativeHandle(ref, () => viewport.current!, []);
    useChatViewportWidth(viewport);
    useLayoutEffect(() => {
      const node = viewport.current;
      if (!node || !autoFollow) return;
      let following = true;
      let lastTop = node.scrollTop;
      const follow = () => {
        if (following) node.scrollTop = node.scrollHeight;
        lastTop = node.scrollTop;
      };
      const onScroll = () => {
        const atBottom =
          node.scrollHeight - node.clientHeight - node.scrollTop <= 24;
        if (atBottom) following = true;
        else if (node.scrollTop < lastTop) following = false;
        lastTop = node.scrollTop;
      };
      const resize = new ResizeObserver(follow);
      const observeContent = () => {
        resize.disconnect();
        resize.observe(node);
        for (const child of node.children) resize.observe(child);
        follow();
      };
      const mutation = new MutationObserver(observeContent);
      mutation.observe(node, {
        childList: true,
        subtree: true,
        characterData: true,
      });
      node.addEventListener("scroll", onScroll, { passive: true });
      observeContent();
      return () => {
        resize.disconnect();
        mutation.disconnect();
        node.removeEventListener("scroll", onScroll);
      };
    }, [autoFollow, conversationKey]);
    return (
      <div
        {...props}
        ref={viewport}
        className={cx("yomni-chat-stage", className)}
      >
        {children}
      </div>
    );
  },
);
export function ChatMessageList({
  children,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...props} className={cx("yomni-chat-message-list", className)}>
      {children}
    </div>
  );
}
export const ChatComposerDock = forwardRef<
  HTMLDivElement,
  HTMLAttributes<HTMLDivElement>
>(function ChatComposerDock({ children, className, ...props }, ref) {
  return (
    <div
      {...props}
      ref={ref}
      className={cx("yomni-chat-composer-dock", className)}
    >
      {children}
    </div>
  );
});
/** A shared compact row for independently contributed composer dock items. */
export function ChatComposerAccessoryDock({
  children,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...props}
      className={cx("yomni-chat-composer-accessory-dock", className)}
    >
      {children}
    </div>
  );
}
export { OverflowActionBar } from "./overflow-action-bar.js";
export { ActionBarLayoutProvider, useActionBarLayoutMenu } from "./action-bar-layout.js";
export type { OverflowActionBarLabels } from "./overflow-action-bar.js";
export { ContributionDisclosure } from "./contribution-disclosure.js";

export function ChatSidebarFooter({
  children,
  className,
  orientation = "horizontal",
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  orientation?: "horizontal" | "vertical";
}) {
  return (
    <div
      {...props}
      className={cx("yomni-chat-sidebar-footer", className)}
      data-orientation={orientation}
    >
      {children}
    </div>
  );
}

export function ChatSidebarFooterExtensions({
  children,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...props}
      className={cx("yomni-chat-sidebar-footer-extensions", className)}
    >
      {children}
    </div>
  );
}
/** Non-modal plugin overlays share a stack and leave the workspace interactive. */
export function ChatOverlayStack({
  children,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...props} className={cx("yomni-chat-overlay-stack", className)}>
      {children}
    </div>
  );
}
export function ChatOverlayCard({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="yomni-chat-overlay-card" aria-label={title}>
      <strong className="yomni-chat-overlay-title">{title}</strong>
      {children}
    </section>
  );
}
export function ChatSidebarSectionHeader({
  title,
  actions,
  className,
}: {
  title: string;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cx("yomni-chat-sidebar-section-header", className)}>
      <span>{title}</span>
      {actions}
    </div>
  );
}
export function ChatSidebarSection({
  children,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...props} className={cx("yomni-chat-sidebar-section", className)}>
      {children}
    </div>
  );
}
export interface ConversationGroup {
  label: string;
  items: readonly { id: string; title: string }[];
}
export function ConversationList({
  groups,
  activeId,
  onSelect,
  itemMenu,
  className,
}: {
  groups: readonly ConversationGroup[];
  activeId?: string;
  onSelect?: (id: string) => void;
  itemMenu?: (item: ConversationGroup["items"][number]) => readonly MenuItem[];
  className?: string;
}) {
  return (
    <div className={cx("yomni-conversation-list", className)}>
      {groups.map((group) => (
        <section key={group.label}>
          <h3>{group.label}</h3>
          {group.items.map((item) => {
            const button = (
              <button
                key={item.id}
                type="button"
                className="yomni-conversation-list-item"
                aria-current={activeId === item.id ? "page" : undefined}
                onClick={() => onSelect?.(item.id)}
              >
                {item.title}
              </button>
            );
            return itemMenu ? (
              <Menu
                key={item.id}
                items={itemMenu(item)}
                label={`${item.title} actions`}
              >
                {button}
              </Menu>
            ) : (
              button
            );
          })}
        </section>
      ))}
    </div>
  );
}
export interface ChatMessageSurfaceProps
  extends Omit<HTMLAttributes<HTMLElement>, "role"> {
  role: "user" | "assistant";
  variant?: "bubble" | "plain";
}
export function ChatMessageSurface({
  role,
  variant,
  className,
  ...props
}: ChatMessageSurfaceProps) {
  const { appearance } = useUi();
  return (
    <article
      {...props}
      className={cx("yomni-chat-message", className)}
      data-role={role}
      data-variant={
        variant ?? (role === "user" ? appearance.messageStyle : "plain")
      }
    />
  );
}
export function ChatMessage({
  role,
  children,
  variant,
}: {
  role: "user" | "assistant";
  children: ReactNode;
  variant?: "bubble" | "plain";
}) {
  return (
    <ChatMessageSurface role={role} variant={variant} data-structure="wrapped">
      <div>{children}</div>
    </ChatMessageSurface>
  );
}
export interface PromptInputProps extends HTMLAttributes<HTMLDivElement> {
  value: string;
  onValueChange: (value: string) => void;
  onSubmit: () => void;
  placeholder?: string;
  attachments?: ReactNode;
  options?: ReactNode;
  submitLabel?: string;
  disabled?: boolean;
  generating?: boolean;
  onStop?: () => void;
  stopLabel?: string;
}
/** Composable surface shared by the demo and host applications. */
export function PromptInputSurface({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={cx("yomni-prompt-input", className)} />;
}
export const PromptInputTextarea = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement>
>(function PromptInputTextarea({ value, ...props }, ref) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => textarea.current!, []);
  const resize = () => {
    const node = textarea.current;
    if (!node) return;
    node.style.height = "0px";
    node.style.height = `${Math.min(160, Math.max(48, node.scrollHeight))}px`;
  };
  useLayoutEffect(resize, [value]);
  return (
    <textarea
      {...props}
      value={value}
      ref={textarea}
      onInput={(event) => {
        resize();
        props.onInput?.(event);
      }}
    />
  );
});
export function PromptInputToolbar({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...props} className={cx("yomni-prompt-input-toolbar", className)} />
  );
}
export function PromptInputActions({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...props} className={cx("yomni-prompt-input-options", className)} />
  );
}
export function PromptInputSubmit({
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...props}
      type="button"
      className={cx("yomni-prompt-input-submit", className)}
    >
      {children ?? <ArrowUp size={17} />}
    </button>
  );
}
export function PromptInput({
  value,
  onValueChange,
  onSubmit,
  placeholder,
  attachments,
  options,
  submitLabel = "Send",
  disabled,
  generating = false,
  onStop,
  stopLabel = "Stop",
  className,
  ...props
}: PromptInputProps) {
  const [composing, setComposing] = useState(false);
  const keydown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !composing &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      if (!disabled && !generating && value.trim()) onSubmit();
    }
  };
  return (
    <PromptInputSurface {...props} className={className}>
      <PromptInputTextarea
        aria-label={placeholder || "Message"}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onValueChange(event.currentTarget.value)}
        onKeyDown={keydown}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={() => setComposing(false)}
      />
      <PromptInputToolbar>
        <div className="yomni-prompt-input-attachments">
          {attachments ?? (
            <ChatToolbarButton aria-label="Attach file" disabled={disabled}>
              <Paperclip size={16} />
            </ChatToolbarButton>
          )}
        </div>
        <PromptInputActions>{options}</PromptInputActions>
        <PromptInputSubmit
          aria-label={generating ? stopLabel : submitLabel}
          disabled={generating ? !onStop : disabled || !value.trim()}
          onClick={generating ? onStop : onSubmit}
        >
          {generating ? (
            <Square size={14} fill="currentColor" />
          ) : (
            <ArrowUp size={17} />
          )}
        </PromptInputSubmit>
      </PromptInputToolbar>
    </PromptInputSurface>
  );
}
export function ChatToolbarButton({
  children,
  className,
  variant = "quiet",
  title,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "quiet" | "outline";
  ref?: Ref<HTMLButtonElement>;
}) {
  const iconOnly = !hasTextLabel(children);
  const button = (
    <button
      {...props}
      aria-label={props["aria-label"] ?? title}
      type="button"
      data-variant={variant}
      data-icon-only={iconOnly || undefined}
      className={cx("yomni-chat-toolbar-button", className)}
    >
      {props["aria-pressed"] === undefined ? (
        children
      ) : (
        <SelectedIconProvider
          active={
            props["aria-pressed"] === true || props["aria-pressed"] === "true"
          }
        >
          {children}
        </SelectedIconProvider>
      )}
    </button>
  );
  return title && iconOnly ? (
    <Tooltip content={title}>{button}</Tooltip>
  ) : (
    button
  );
}
/** Shared composer mode presentation, used by built-in and external mode contributions. */
export function ComposerModeMenuItem({
  label,
  icon,
  selected,
  hasPopup,
  disabled,
  onSelect,
}: {
  label: string;
  icon?: string | undefined;
  selected?: boolean | undefined;
  hasPopup?: "menu" | undefined;
  disabled?: boolean | undefined;
  onSelect: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const Icon = icon ? resolveAppIcon(icon) : GitBranch;
  return (
    <ChatToolbarButton
      className="yomni-composer-mode-menu-item"
      aria-pressed={selected}
      aria-haspopup={hasPopup}
      disabled={disabled}
      onClick={onSelect}
    >
      <Icon size={15} aria-hidden="true" />
      <span>{label}</span>
      {selected && (
        <Check
          className="yomni-composer-mode-check"
          size={14}
          aria-hidden="true"
        />
      )}
    </ChatToolbarButton>
  );
}
export function ComposerModeChip({
  label,
  icon,
  removeLabel,
  disabled,
  onRemove,
}: {
  label: string;
  icon?: string | undefined;
  removeLabel: string;
  disabled?: boolean | undefined;
  onRemove: () => void;
}) {
  const Icon = icon ? resolveAppIcon(icon) : GitBranch;
  return (
    <span className="yomni-composer-mode-chip composer-mode-chip">
      <Icon size={14} aria-hidden="true" />
      <span className="yomni-composer-mode-label">{label}</span>
      <ChatToolbarButton
        className="yomni-composer-mode-remove"
        title={removeLabel}
        disabled={disabled}
        onClick={onRemove}
      >
        <X size={12} aria-hidden="true" />
      </ChatToolbarButton>
    </span>
  );
}
type ComposerModeDismiss = {
  label: string;
  disabled?: boolean | undefined;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
};

function ComposerModeControl({
  children,
  dismiss,
}: {
  children: ReactNode;
  dismiss?: ComposerModeDismiss | undefined;
}) {
  if (!dismiss) return <>{children}</>;
  return (
    <span className="yomni-composer-mode-control">
      {children}
      <ChatToolbarButton
        className="yomni-composer-mode-dismiss"
        title={dismiss.label}
        disabled={dismiss.disabled}
        onClick={dismiss.onClick}
      >
        <X size={11} aria-hidden="true" />
      </ChatToolbarButton>
    </span>
  );
}

export function ComposerModeIndicator({
  label,
  icon,
  dismiss,
}: {
  label: string;
  icon?: string | undefined;
  dismiss?: ComposerModeDismiss | undefined;
}) {
  const Icon = icon ? resolveAppIcon(icon) : GitBranch;
  return (
    <ComposerModeControl dismiss={dismiss}>
      <Tooltip content={label}>
        <span
          className="yomni-composer-mode-icon"
          data-active="true"
          role="img"
          aria-label={label}
          tabIndex={0}
        >
          <Icon size={15} aria-hidden="true" />
        </span>
      </Tooltip>
    </ComposerModeControl>
  );
}

export function ComposerModePicker({
  title,
  value,
  icon,
  menu,
  items,
  disabled,
  active = true,
  hint,
  badgeIcon,
  onDisable,
  disableLabel,
}: {
  title: string;
  value: string;
  icon?: string | undefined;
  menu: HTMLElement | null;
  items: readonly MenuItem[];
  disabled?: boolean | undefined;
  active?: boolean | undefined;
  hint?: string | undefined;
  badgeIcon?: string | undefined;
  onDisable?: (() => void) | undefined;
  disableLabel?: string | undefined;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const open = !!anchor;
  const BadgeIcon = badgeIcon ? resolveAppIcon(badgeIcon) : undefined;
  const Icon = resolveAppIcon(icon ?? "sliders-horizontal");
  const label = `${title} · ${value}`;
  const summary = menu?.closest("details")?.querySelector("summary");
  const close = () => {
    setAnchor(null);
    (trigger.current ?? summary)?.focus({ preventScroll: true });
  };
  const escape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !open) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };
  return (
    <>
      {menu &&
        createPortal(
          <ComposerModeMenuItem
            label={title}
            icon={icon ?? "sliders-horizontal"}
            selected={onDisable ? active : undefined}
            hasPopup={onDisable && active ? undefined : "menu"}
            disabled={disabled}
            onSelect={(event) => {
              const details = event.currentTarget.closest("details");
              if (details) details.open = false;
              if (active && onDisable) {
                summary?.focus({ preventScroll: true });
                onDisable();
              } else {
                setAnchor(trigger.current ?? summary ?? null);
              }
            }}
          />,
          menu,
        )}
      {(!onDisable || active) && (
        <ComposerModeControl
          dismiss={
            onDisable && disableLabel
              ? {
                  label: disableLabel,
                  disabled,
                  onClick: (event) => {
                    if (event.detail === 0)
                      summary?.focus({ preventScroll: true });
                    setAnchor(null);
                    onDisable();
                  },
                }
              : undefined
          }
        >
          <Tooltip content={label}>
            <ChatToolbarButton
              ref={trigger}
              className="yomni-composer-mode-icon yomni-composer-mode-picker"
              data-active={active}
              data-badge={badgeIcon}
              aria-label={label}
              aria-haspopup="menu"
              aria-expanded={open}
              disabled={disabled}
              onClick={(event) => setAnchor(open ? null : event.currentTarget)}
              onKeyDownCapture={escape}
            >
              <Icon size={15} aria-hidden="true" />
              {BadgeIcon && (
                <span className="yomni-composer-mode-badge" aria-hidden="true">
                  <BadgeIcon size={10} />
                </span>
              )}
            </ChatToolbarButton>
          </Tooltip>
        </ComposerModeControl>
      )}
      <PopoverMorph
        className="yomni-menu-popover yomni-menu-dropdown yomni-menu-compact"
        open={open}
        onOpenChange={(next) => {
          if (!next) setAnchor(null);
        }}
        anchor={anchor}
        placement="above-start"
      >
        <div onKeyDownCapture={escape}>
          <MenuPanel label={title}>
            {hint && <div className="yomni-composer-mode-hint">{hint}</div>}
            <MenuItems items={items} autoFocus close={close} />
          </MenuPanel>
        </div>
      </PopoverMorph>
    </>
  );
}
export function ChatSidePanelButton({
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <ChatToolbarButton {...props} className={className}>
      <PanelRight size={16} />
    </ChatToolbarButton>
  );
}
