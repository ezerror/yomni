"use client";
import { forwardRef, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type HTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import { ArrowUp, Paperclip, PanelRight } from "lucide-react";
import { AnimatedSidebarProvider } from "./animated-sidebar.js";
import { Menu, type MenuItem } from "./menu.js";
import { cx } from "./provider.js";

export interface ChatAppProps extends HTMLAttributes<HTMLDivElement> { sidebar: ReactNode; children: ReactNode; sidebarWidth?: number; }
export function ChatApp({ sidebar, sidebarWidth = 256, children, className, style, ...props }: ChatAppProps) {
  return <AnimatedSidebarProvider className={cx("mu-chat-app", className)} style={{ ...style, "--mu-chat-sidebar-width": `${sidebarWidth}px` } as CSSProperties} {...props}><div className="mu-chat-app-sidebar">{sidebar}</div><div className="mu-chat-app-main">{children}</div></AnimatedSidebarProvider>;
}
export interface ChatTopbarProps extends HTMLAttributes<HTMLElement> { title: string; actions?: ReactNode; }
export function ChatTopbar({ title, actions, className, ...props }: ChatTopbarProps) { return <header {...props} className={cx("mu-chat-topbar", className)}><strong>{title}</strong>{actions && <div className="mu-chat-topbar-actions">{actions}</div>}</header>; }
export function ChatEmptyState({ icon, title, description, className }: { icon: ReactNode; title: string; description?: string; className?: string }) { return <div className={cx("mu-chat-empty", className)}><span className="mu-chat-empty-icon">{icon}</span><h2>{title}</h2>{description && <p>{description}</p>}</div>; }
export const ChatStage = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function ChatStage({ children, className, ...props }, ref) { return <div {...props} ref={ref} className={cx("mu-chat-stage", className)}>{children}</div>; });
export function ChatMessageList({ children, className, ...props }: HTMLAttributes<HTMLDivElement>) { return <div {...props} className={cx("mu-chat-message-list", className)}>{children}</div>; }
export function ChatComposerDock({ children, className, ...props }: HTMLAttributes<HTMLDivElement>) { return <div {...props} className={cx("mu-chat-composer-dock", className)}>{children}</div>; }
export function ChatSidebarSectionHeader({ title, actions, className }: { title: string; actions?: ReactNode; className?: string }) { return <div className={cx("mu-chat-sidebar-section-header", className)}><span>{title}</span>{actions}</div>; }
export function ChatSidebarSection({ children, className, ...props }: HTMLAttributes<HTMLDivElement>) { return <div {...props} className={cx("mu-chat-sidebar-section", className)}>{children}</div>; }
export interface ConversationGroup { label: string; items: readonly { id: string; title: string }[]; }
export function ConversationList({ groups, activeId, onSelect, itemMenu, className }: { groups: readonly ConversationGroup[]; activeId?: string; onSelect?: (id: string) => void; itemMenu?: (item: ConversationGroup["items"][number]) => readonly MenuItem[]; className?: string }) { return <div className={cx("mu-conversation-list", className)}>{groups.map((group) => <section key={group.label}><h3>{group.label}</h3>{group.items.map((item) => { const button = <button key={item.id} type="button" className="mu-conversation-list-item" aria-current={activeId === item.id ? "page" : undefined} onClick={() => onSelect?.(item.id)} title={item.title}>{item.title}</button>; return itemMenu ? <Menu key={item.id} items={itemMenu(item)} label={`${item.title} actions`}>{button}</Menu> : button; })}</section>)}</div>; }
export function ChatMessage({ role, children, variant = "bubble" }: { role: "user" | "assistant"; children: ReactNode; variant?: "bubble" | "plain" }) { return <div className="mu-chat-message" data-role={role} data-variant={variant}><div>{children}</div></div>; }
export interface PromptInputProps extends HTMLAttributes<HTMLDivElement> { value: string; onValueChange: (value: string) => void; onSubmit: () => void; placeholder?: string; attachments?: ReactNode; options?: ReactNode; submitLabel?: string; disabled?: boolean; }
export function PromptInput({ value, onValueChange, onSubmit, placeholder, attachments, options, submitLabel = "Send", disabled, className, ...props }: PromptInputProps) {
  const [composing, setComposing] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => { if (textarea.current) { textarea.current.style.height = "0px"; textarea.current.style.height = `${Math.min(160, Math.max(48, textarea.current.scrollHeight))}px`; } }, [value]);
  const keydown = (event: KeyboardEvent<HTMLTextAreaElement>) => { if (event.key === "Enter" && !event.shiftKey && !composing) { event.preventDefault(); if (!disabled && value.trim()) onSubmit(); } };
  return <div {...props} className={cx("mu-prompt-input", className)}><textarea ref={textarea} aria-label={placeholder || "Message"} placeholder={placeholder} value={value} onChange={(event) => onValueChange(event.currentTarget.value)} onKeyDown={keydown} onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)} /><div className="mu-prompt-input-toolbar"><div className="mu-prompt-input-attachments">{attachments ?? <button type="button" aria-label="Attach file" disabled={disabled}><Paperclip size={16} /></button>}</div><div className="mu-prompt-input-options">{options}</div><button type="button" className="mu-prompt-input-submit" aria-label={submitLabel} disabled={disabled || !value.trim()} onClick={onSubmit}><ArrowUp size={17} /></button></div></div>;
}
export function ChatToolbarButton({ children, className, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) { return <button {...props} type="button" className={cx("mu-chat-toolbar-button", className)}>{children}</button>; }
export function ChatSidePanelButton({ className, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) { return <ChatToolbarButton {...props} className={className}><PanelRight size={16} /></ChatToolbarButton>; }
