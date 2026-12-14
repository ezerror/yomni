"use client";
import { AppearanceIcon } from "./icon-appearance.js";
import { Menu } from "./menu.js";
import { useId, type ComponentProps, type ReactNode } from "react";
import {
  Folder,
  FolderOpen,
  Server,
  MoreHorizontal,
  Pin,
  ArrowUpRight,
  MessageSquare,
  LayoutGrid,
  List,
  PanelLeftClose,
} from "./icons.js";
import { Button, IconButton } from "./primitives.js";
import { Tooltip } from "./tooltip.js";

/** Preserve the user's icon, color and remote workspace identity in every projection. */
export function ProjectMark({
  project,
  open = false,
  size = 16,
}: {
  project:
    | {
        name: string;
        source?: string | undefined;
        appearance?: ComponentProps<typeof AppearanceIcon>["value"];
      }
    | undefined;
  open?: boolean;
  size?: number;
}) {
  const value = project?.appearance;
  const custom = value?.color && value.color !== "default";
  const fallback =
    project?.source === "ssh" ? (
      <Server size={size} />
    ) : project && !custom ? (
      <WorkspaceFolder name={project.name} open={open} size={size} />
    ) : open ? (
      <FolderOpen size={size} />
    ) : (
      <Folder size={size} />
    );
  return (
    <AppearanceIcon
      size={size}
      fallback={fallback}
      {...(value ? { value } : {})}
    />
  );
}
function WorkspaceFolder({
  name,
  open = false,
  size = 16,
}: {
  name: string;
  open?: boolean;
  size?: number;
}) {
  const i = Array.from(name).reduce(
    (n, ch) => (n * 31 + ch.charCodeAt(0)) >>> 0,
    0,
  );
  const id = useId().replaceAll(":", "");
  const color = [
    "#69c9af",
    "#94a9ff",
    "#e5ae72",
    "#bf99e8",
    "#ee9395",
    "#9cbad6",
    "#88b99c",
  ][i % 7];
  return (
    <svg
      className="yomni-workspace-folder"
      data-open={open}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={id} x1="0" x2=".5" y1="0" y2="1">
          <stop stopColor={color} />
          <stop offset="1" stopColor={color} stopOpacity=".52" />
        </linearGradient>
      </defs>
      <path
        d="M2 6q0-2 2-2h5l2.6 2.6H20q2 0 2 2V18q0 2-2 2H4q-2 0-2-2Z"
        fill={color}
        fillOpacity=".4"
        stroke={color}
        strokeWidth=".95"
      />
      <path d="M5 8h14v8H5Z" fill="var(--yomni-page)" opacity=".85" />
      <path
        className="yomni-folder-flap"
        d="M1.4 10Q1.25 8.8 3 8.8h18q1.5 0 1.4 1.4l-.9 7.8q-.2 2-2.2 2H4.7q-1.9 0-2.1-1.9Z"
        fill={"url(#" + id + ")"}
        stroke={color}
        strokeWidth=".9"
      />
    </svg>
  );
}
const relativeTime = {
  en: new Intl.RelativeTimeFormat("en", { numeric: "auto", style: "short" }),
  zh: new Intl.RelativeTimeFormat("zh", { numeric: "auto", style: "short" }),
};
const ageUnits = [
  [365 * 86400, "year"],
  [30 * 86400, "month"],
  [7 * 86400, "week"],
  [86400, "day"],
  [3600, "hour"],
  [60, "minute"],
] as const;

export function workspaceAge(value: string, locale: string, now = Date.now()) {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return;
  const age = Math.max(0, Math.floor((now - time) / 1000));
  if (age < 60)
    return { value, label: locale.startsWith("zh") ? "刚刚" : "Just now" };
  const [unitSeconds, unit] = ageUnits.find(([size]) => age >= size) ?? [
    60,
    "minute",
  ];
  const formatter = relativeTime[locale.startsWith("zh") ? "zh" : "en"];
  return {
    value,
    label: formatter.format(-Math.floor(age / unitSeconds), unit),
  };
}

export function ProjectRail({
  items,
  activeId,
  onSelect,
  onClose,
  label,
  closeLabel,
  disabled,
}: {
  items: readonly { id: string; name: string; icon?: ReactNode }[];
  activeId?: string | undefined;
  label: string;
  closeLabel: string;
  disabled?: boolean;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <nav className="yomni-project-rail" aria-label={label}>
      <div>
        {items.map((item) => (
          <Tooltip key={item.id} content={item.name}>
            <IconButton
              variant="ghost"
              type="button"
              aria-label={item.name}
              aria-current={activeId === item.id ? "page" : undefined}
              disabled={disabled}
              onClick={() => onSelect(item.id)}
            >
              {item.icon ?? (
                <span aria-hidden="true">
                  {Array.from(item.name.trim())[0]?.toUpperCase()}
                </span>
              )}
            </IconButton>
          </Tooltip>
        ))}
      </div>
      <Tooltip content={closeLabel}>
        <IconButton
          type="button"
          variant="ghost"
          aria-label={closeLabel}
          onClick={onClose}
        >
          <PanelLeftClose size={15} />
        </IconButton>
      </Tooltip>
    </nav>
  );
}

export function LayoutToggle({
  grid,
  onChange,
  listLabel,
  gridLabel,
}: {
  grid: boolean;
  onChange: (next: boolean) => void;
  listLabel: string;
  gridLabel: string;
}) {
  const label = grid ? listLabel : gridLabel;
  const Icon = grid ? List : LayoutGrid;
  return (
    <Tooltip content={label}>
      <IconButton
        type="button"
        variant="ghost"
        className="yomni-layout-toggle"
        aria-label={label}
        onClick={() => onChange(!grid)}
      >
        <Icon key={label} size={14} />
      </IconButton>
    </Tooltip>
  );
}

/** Each tick represents a share of the largest file in this change set. */
export function ChangeMeter({
  added,
  removed,
  maximum = added + removed,
}: {
  added: number;
  removed: number;
  maximum?: number;
}) {
  const total = added + removed;
  if (!total) return null;
  const ticks = 18;
  const used = Math.max(
    Number(added > 0) + Number(removed > 0),
    Math.round((ticks * total) / Math.max(total, maximum)),
  );
  const deleted = Math.max(
    Number(removed > 0),
    Math.min(used - Number(added > 0), Math.round((used * removed) / total)),
  );
  return (
    <span className="yomni-change-meter" aria-hidden="true">
      {Array.from({ length: ticks }, (_, i) => (
        <i
          key={i}
          data-kind={i < deleted ? "deleted" : i < used ? "added" : "unused"}
        />
      ))}
    </span>
  );
}

export function ResumeList({
  title,
  action,
  items,
}: {
  title: string;
  action?: ReactNode;
  items: readonly {
    id: string;
    title: string;
    time: string;
    open: () => void;
  }[];
}) {
  if (!items.length) return null;
  return (
    <section
      className="yomni-resume-list yomni-workspace-reveal"
      aria-label={title}
    >
      <header>
        <strong>{title}</strong>
        {action}
      </header>
      {items.map((item) => (
        <Button type="button" variant="ghost" key={item.id} onClick={item.open}>
          <MessageSquare size={14} />
          <span>{item.title}</span>
          <time>{item.time}</time>
          <ArrowUpRight size={13} />
        </Button>
      ))}
    </section>
  );
}

export interface WorkspaceShortcut {
  id: string;
  label: string;
  icon: import("react").ComponentType<{ size?: number }>;
  image?: string | undefined;
  tone?: string | undefined;
  run: () => void;
}
export function WorkspaceShortcuts({
  items,
  pinned,
  onPin,
  label,
  customize,
}: {
  items: readonly WorkspaceShortcut[];
  pinned: readonly string[];
  onPin: (id: string) => void;
  label: string;
  customize: string;
}) {
  if (!items.length) return null;
  const shown = pinned
    .flatMap((id) => items.filter((item) => item.id === id))
    .slice(0, 5);
  return (
    <div className="yomni-workspace-shortcuts" role="group" aria-label={label}>
      {shown.map(({ id, label, icon: Icon, image, tone, run }) => (
        <Tooltip key={id} content={label}>
          <IconButton
            type="button"
            variant="ghost"
            aria-label={label}
            onClick={run}
            data-tone={tone}
          >
            {image ? (
              <img
                alt=""
                width={16}
                height={16}
                src={image}
                draggable={false}
                referrerPolicy="no-referrer"
              />
            ) : (
              <Icon size={16} />
            )}
          </IconButton>
        </Tooltip>
      ))}
      <Menu
        label={label}
        size="compact"
        popupPlacement="above-start"
        triggerContent={<MoreHorizontal size={16} />}
        items={[
          ...items.map(({ label, icon, run }) => ({
            label,
            icon,
            onSelect: run,
          })),
          {
            separatorBefore: true,
            label: customize,
            icon: Pin,
            children: items.map((item) => ({
              label: item.label,
              checked: pinned.includes(item.id),
              onSelect: () => onPin(item.id),
            })),
          },
        ]}
      />
    </div>
  );
}
