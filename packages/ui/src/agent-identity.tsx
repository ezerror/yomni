"use client";
import type { ReactNode } from "react";
import {
  Bot,
  Users,
  Code2,
  Compass,
  BookOpen,
  Sparkles,
  ChevronRight,
} from "./icons.js";
import { cx } from "./provider.js";

export type AgentAvatarIcon =
  | "bot"
  | "users"
  | "code"
  | "compass"
  | "book"
  | "sparkles";
export interface AgentIdentityProps {
  avatar?: ReactNode;
  name: string;
  icon?: AgentAvatarIcon | undefined;
  role?: string | undefined;
  className?: string | undefined;
}
export function AgentAvatar({
  icon = "bot",
}: {
  icon?: AgentAvatarIcon | undefined;
}) {
  const Icon =
    {
      bot: Bot,
      users: Users,
      code: Code2,
      compass: Compass,
      book: BookOpen,
      sparkles: Sparkles,
    }[icon] ?? Bot;
  return (
    <span className="yomni-agent-avatar" data-icon={icon} aria-hidden="true">
      <Icon size={16} />
    </span>
  );
}
export function AgentIdentity({
  name,
  avatar,
  icon,
  role,
  className,
}: AgentIdentityProps) {
  return (
    <div className={cx("yomni-agent-identity", className)}>
      {avatar ?? <AgentAvatar icon={icon} />}
      <strong>{name}</strong>
      {role && <span className="yomni-agent-role">{role}</span>}
    </div>
  );
}
/** A compact task entry; transcript content and navigation belong to its consumer. */
export function AgentTaskButton({
  name,
  icon,
  status,
  active,
  preview,
  onClick,
  label,
}: AgentIdentityProps & {
  status: string;
  active?: boolean;
  preview?: ReactNode;
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      className="yomni-agent-task"
      onClick={onClick}
      aria-label={label}
    >
      <AgentAvatar icon={icon} />
      <span className="yomni-agent-task-body">
        <span className="yomni-agent-task-heading">
          <strong>{name}</strong>
          <span data-active={active || undefined}>{status}</span>
        </span>
        {preview && <span className="yomni-agent-task-preview">{preview}</span>}
      </span>
      <ChevronRight size={14} aria-hidden="true" />
    </button>
  );
}
