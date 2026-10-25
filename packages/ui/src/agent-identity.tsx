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
    <span className="mu-agent-avatar" data-icon={icon} aria-hidden="true">
      <Icon size={16} />
    </span>
  );
}
export function AgentIdentity({
  name,
  icon,
  role,
  className,
}: AgentIdentityProps) {
  return (
    <div className={cx("mu-agent-identity", className)}>
      <AgentAvatar icon={icon} />
      <strong>{name}</strong>
      {role && <span className="mu-agent-role">{role}</span>}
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
      className="mu-agent-task"
      onClick={onClick}
      aria-label={label}
    >
      <AgentAvatar icon={icon} />
      <span className="mu-agent-task-body">
        <span className="mu-agent-task-heading">
          <strong>{name}</strong>
          <span data-active={active || undefined}>{status}</span>
        </span>
        {preview && <span className="mu-agent-task-preview">{preview}</span>}
      </span>
      <ChevronRight size={14} aria-hidden="true" />
    </button>
  );
}
