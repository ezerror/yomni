"use client";
import { AppearanceIcon } from "./icon-appearance.js";
import { Menu } from "./menu.js";
import { Dialog } from "./dialog.js";
import {
  GripVertical,
  ArrowUp,
  ArrowDown,
  PinOff,
  SlidersHorizontal,
  Settings2,
} from "lucide-react";
import { useState, useId, type ComponentProps, type ReactNode } from "react";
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
  addAction,
  items,
  activeId,
  onSelect,
  onClose,
  label,
  closeLabel,
  disabled,
}: {
  addAction?: ReactNode;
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
      {addAction}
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
  image?: string | undefined;
  tone?: string | undefined;
  detail?: string;
  configured?: boolean;
  icon: import("react").ComponentType<{ size?: number }>;
  run: () => void;
  chooseAction?: () => void;
  selected?: boolean | undefined;
}
export interface ShortcutPreferences {
  order: readonly string[];
  pins: readonly string[];
}
type ShortcutEditorProps = {
  items: readonly WorkspaceShortcut[];
  preferences: ShortcutPreferences;
  onChange: (value: ShortcutPreferences | null) => void;
  manage: () => void;
  locale: string;
};
type SimpleShortcutProps = {
  items: readonly WorkspaceShortcut[];
  pinned: readonly string[];
  onPin: (id: string) => void;
  label: string;
  customize: string;
};
export function WorkspaceShortcuts(
  props: ShortcutEditorProps | SimpleShortcutProps,
) {
  const { items } = props;
  const editor = "preferences" in props ? props : undefined;
  const simple = "pinned" in props ? props : undefined;
  const zh = editor?.locale.startsWith("zh");
  const [edit, setEdit] = useState(false);
  const [drag, setDrag] = useState<string>();
  const [target, setTarget] = useState<string>();
  if (!items.length) return null;
  const label = simple?.label ?? (zh ? "对话工具" : "Chat tools");
  const customize = zh ? "自定义输入框" : "Customize composer";
  const settings = zh ? "管理连接器" : "Manage connectors";
  const pins = editor?.preferences.pins ?? simple!.pinned;
  const remaining = new Map(items.map((item) => [item.id, item]));
  const ordered: WorkspaceShortcut[] = [];
  for (const id of editor?.preferences.order ?? pins) {
    const item = remaining.get(id);
    if (item) {
      ordered.push(item);
      remaining.delete(id);
    }
  }
  ordered.push(...remaining.values());
  const shown = ordered.filter((item) => pins.includes(item.id)).slice(0, 5);
  const quick = simple
    ? items
    : ordered.filter(
        (item, i) => i < 4 || item.configured || pins.includes(item.id),
      );
  const choices = ordered.filter((item) => item.chooseAction);
  const others = ordered.filter((item) => !quick.includes(item));
  const action = ({ label, icon, run, selected }: WorkspaceShortcut) => ({
    ...(selected ? { checked: true } : {}),
    label,
    icon,
    onSelect: run,
  });
  function move(from: number, to: number) {
    if (
      from < 0 ||
      to < 0 ||
      from >= ordered.length ||
      to >= ordered.length ||
      from === to
    )
      return;
    const order = ordered.map((i) => i.id);
    order.splice(to, 0, ...order.splice(from, 1));
    editor?.onChange({ pins, order });
  }
  const control = (
    name: string,
    icon: ReactNode,
    action: () => void,
    disabled = false,
  ) => (
    <Tooltip content={name}>
      <IconButton
        type="button"
        aria-label={name}
        variant="ghost"
        disabled={disabled}
        onClick={action}
      >
        {icon}
      </IconButton>
    </Tooltip>
  );
  return (
    <div className="yomni-workspace-shortcuts" role="group" aria-label={label}>
      {shown.map(({ id, label, icon: Icon, run, tone, image, selected }) => (
        <Tooltip key={id} content={label}>
          <IconButton
            type="button"
            variant="ghost"
            aria-label={label}
            onClick={run}
            aria-pressed={selected}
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
          ...quick.map(action),
          ...(others.length
            ? [
                {
                  label: zh ? "更多连接器" : "More connectors",
                  icon: LayoutGrid,
                  children: others.map(action),
                },
              ]
            : []),
          ...(choices.length
            ? [
                {
                  label: zh ? "指定操作" : "Choose action",
                  icon: List,
                  children: choices.map(({ label, icon, chooseAction }) => ({
                    label,
                    icon,
                    onSelect: () => chooseAction?.(),
                  })),
                },
              ]
            : []),
          ...(editor
            ? [
                {
                  separatorBefore: true,
                  label: customize,
                  icon: SlidersHorizontal,
                  onSelect: () => setEdit(true),
                },
                { label: settings, icon: Settings2, onSelect: editor.manage },
              ]
            : [
                {
                  separatorBefore: true,
                  label: simple!.customize,
                  icon: Pin,
                  children: items.map((item) => ({
                    label: item.label,
                    checked: pins.includes(item.id),
                    onSelect: () => simple!.onPin(item.id),
                  })),
                },
              ]),
        ]}
      />
      {editor && edit && (
        <Dialog
          open
          title={customize}
          size="compact"
          className="yomni-shortcut-editor"
          icon={<SlidersHorizontal size={16} />}
          onOpenChange={setEdit}
          footerStart={
            <Button
              variant="quiet"
              size="small"
              onClick={() => {
                setEdit(false);
                editor.manage();
              }}
            >
              {settings}
            </Button>
          }
          footer={
            <Button size="small" onClick={() => setEdit(false)}>
              {zh ? "完成" : "Done"}
            </Button>
          }
        >
          <div className="yomni-shortcut-caption">
            <span>
              {zh ? "常用工具" : "Frequently used tools"} · {shown.length}/5
            </span>
            <Button
              variant="quiet"
              size="small"
              onClick={() => editor.onChange(null)}
            >
              {zh ? "恢复默认" : "Restore defaults"}
            </Button>
          </div>
          <div className="yomni-shortcut-order">
            {ordered.map(({ id, label, detail, icon: Icon }, i) => {
              const pinned = pins.includes(id);
              return (
                <div
                  key={id}
                  data-target={target === id || undefined}
                  data-pinned={pinned || undefined}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", label);
                    setDrag(id);
                  }}
                  onDragOver={(e) => {
                    if (drag) {
                      e.preventDefault();
                      setTarget(id);
                    }
                  }}
                  onDrop={(e) => {
                    if (!drag) return;
                    e.preventDefault();
                    move(
                      ordered.findIndex((a) => a.id === drag),
                      i,
                    );
                    setDrag(undefined);
                    setTarget(undefined);
                  }}
                  onDragEnd={() => {
                    setDrag(undefined);
                    setTarget(undefined);
                  }}
                >
                  <GripVertical size={13} />
                  <Icon size={17} />
                  <strong>{label}</strong>
                  <span>{detail}</span>
                  {control(
                    (zh ? "上移 " : "Move up ") + label,
                    <ArrowUp size={13} />,
                    () => move(i, i - 1),
                    i === 0,
                  )}
                  {control(
                    (zh ? "下移 " : "Move down ") + label,
                    <ArrowDown size={13} />,
                    () => move(i, i + 1),
                    i === ordered.length - 1,
                  )}
                  {control(
                    (pinned
                      ? zh
                        ? "取消固定 "
                        : "Unpin "
                      : zh
                        ? "固定 "
                        : "Pin ") + label,
                    pinned ? <Pin size={14} /> : <PinOff size={14} />,
                    () => {
                      const next = pinned
                        ? pins.filter((p) => p !== id)
                        : [...pins, id];
                      editor.onChange({
                        order: ordered.map((a) => a.id),
                        pins: next,
                      });
                    },
                    !pinned && shown.length >= 5,
                  )}
                </div>
              );
            })}
          </div>
        </Dialog>
      )}
    </div>
  );
}
