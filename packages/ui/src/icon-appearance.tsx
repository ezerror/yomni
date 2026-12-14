"use client";
import {
  cloneElement,
  isValidElement,
  useRef,
  useId,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Popover } from "radix-ui";
import { Button, IconButton } from "./primitives.js";
import { Tooltip } from "./tooltip.js";
import { useUi } from "./provider.js";
import {
  Folder,
  Check,
  Code2,
  Terminal,
  Rocket,
  Globe,
  BookOpen,
  Bookmark,
  Coffee,
  Camera,
  Paintbrush,
  Box,
  Heart,
  Star,
  Brain,
  Database,
  Puzzle,
  Headphones,
  ImageIcon,
  Building2,
  Compass,
  Shield,
  Bot,
  PawPrint,
  Target,
  type AppIcon,
} from "./icons.js";

export interface IconAppearance {
  icon: string;
  color: string;
}
export const defaultIconAppearance: IconAppearance = {
  icon: "auto",
  color: "default",
};
const icons: readonly [string, AppIcon, string, string][] = [
  ["folder", Folder, "Folder", "文件夹"],
  ["code", Code2, "Code", "代码"],
  ["terminal", Terminal, "Terminal", "终端"],
  ["rocket", Rocket, "Rocket", "火箭"],
  ["globe", Globe, "Globe", "地球"],
  ["book", BookOpen, "Book", "书籍"],
  ["bookmark", Bookmark, "Bookmark", "书签"],
  ["coffee", Coffee, "Coffee", "咖啡"],
  ["camera", Camera, "Camera", "相机"],
  ["brush", Paintbrush, "Brush", "画笔"],
  ["cube", Box, "Cube", "方块"],
  ["heart", Heart, "Heart", "爱心"],
  ["star", Star, "Star", "星星"],
  ["brain", Brain, "Brain", "大脑"],
  ["database", Database, "Database", "数据库"],
  ["puzzle", Puzzle, "Puzzle", "拼图"],
  ["headphones", Headphones, "Headphones", "耳机"],
  ["image", ImageIcon, "Image", "图像"],
  ["building", Building2, "Building", "建筑"],
  ["compass", Compass, "Compass", "指南针"],
  ["shield", Shield, "Shield", "盾牌"],
  ["bot", Bot, "Robot", "机器人"],
  ["paw", PawPrint, "Paw", "爪印"],
  ["target", Target, "Target", "目标"],
];
const colors = [
  ["default", "", "Default", "默认"],
  ["blue", "#3c78d8", "Blue", "蓝色"],
  ["teal", "#198b91", "Teal", "青色"],
  ["green", "#47864c", "Green", "绿色"],
  ["yellow", "#aa7f17", "Yellow", "黄色"],
  ["orange", "#c47a34", "Orange", "橙色"],
  ["red", "#ca5b61", "Red", "红色"],
  ["pink", "#be6091", "Pink", "粉色"],
  ["purple", "#9961bd", "Purple", "紫色"],
  ["violet", "#726cc7", "Violet", "蓝紫色"],
  ["slate", "#75869b", "Slate", "灰蓝色"],
  ["brown", "#a27c60", "Brown", "棕色"],
] as const;
export function iconAppearanceColor(key?: string): string {
  const color = colors.find(([id]) => id === key)?.[1];
  return color
    ? `color-mix(in srgb, var(--yomni-ink) 18%, ${color})`
    : "var(--yomni-ink)";
}
export function AppearanceIcon({
  value,
  fallback,
  size = 16,
}: {
  value?: IconAppearance;
  fallback?: ReactNode;
  size?: number;
}) {
  const Glyph = icons.find(([id]) => id === value?.icon)?.[1];
  const color = iconAppearanceColor(value?.color);
  const glyph = Glyph ? (
    <Glyph size={size} weight="regular" />
  ) : (
    (fallback ?? <Folder size={size} weight="regular" />)
  );
  return (
    <span
      className="yomni-appearance-icon"
      data-appearance-icon={value?.icon ?? "auto"}
      data-appearance-color={value?.color ?? "default"}
      style={{
        color,
        flex: "none",
        width: size,
        height: size,
        maskImage: "none",
      }}
    >
      {isValidElement<{ style?: CSSProperties }>(glyph)
        ? cloneElement(glyph, { style: { ...glyph.props.style, color } })
        : glyph}
    </span>
  );
}
/** Shared, controlled presentation picker. Persistence remains with the owning plugin. */
export function IconAppearancePicker({
  value,
  onChange,
  label,
  triggerText,
  disabled,
  fallback,
  locale: requestedLocale,
}: {
  value: IconAppearance;
  onChange(value: IconAppearance): void;
  label: string;
  triggerText?: string;
  disabled?: boolean;
  fallback?: ReactNode;
  locale?: string;
}) {
  const { locale, portal } = useUi();
  const zh = (requestedLocale ?? locale).startsWith("zh"),
    [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [hint, setHint] = useState(false);
  const text = (en: string, cn: string) => (zh ? cn : en);
  const triggerProps = {
    ref: trigger,
    "aria-label": label,
    disabled,
    "aria-haspopup": "dialog" as const,
    "aria-expanded": open,
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tooltip content={label} open={hint && !open} onOpenChange={setHint}>
        <Popover.Trigger asChild>
          {triggerText ? (
            <Button {...triggerProps} size="small">
              {triggerText}
            </Button>
          ) : (
            <IconButton {...triggerProps} className="yomni-appearance-trigger">
              <AppearanceIcon value={value} fallback={fallback} size={20} />
            </IconButton>
          )}
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal
        container={
          trigger.current?.closest<HTMLElement>('[data-ui-overlay="dialog"]') ??
          portal ??
          undefined
        }
      >
        <Popover.Content
          ref={content}
          tabIndex={-1}
          className="yomni-appearance-picker"
          data-ui-overlay="popover"
          style={{ pointerEvents: "auto" }}
          aria-label={label}
          align={triggerText ? "end" : "start"}
          sideOffset={6}
          collisionPadding={8}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            content.current?.focus();
          }}
          onKeyDownCapture={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
          }}
          onEscapeKeyDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus();
            setHint(false);
          }}
        >
          <div
            className="yomni-appearance-grid"
            role="group"
            aria-label={text("Icon", "图标")}
          >
            {icons.map(([id, Glyph, en, cn]) => (
              <Tooltip key={id} content={text(en, cn)}>
                <IconButton
                  aria-label={text(en, cn)}
                  aria-pressed={value.icon === id}
                  onClick={() => onChange({ ...value, icon: id })}
                >
                  <Glyph size={16} weight="regular" />
                </IconButton>
              </Tooltip>
            ))}
          </div>
          <div
            className="yomni-appearance-colors"
            role="group"
            aria-label={text("Color", "颜色")}
          >
            {colors.map(([id, , en, cn]) => (
              <Tooltip key={id} content={text(en, cn)}>
                <IconButton
                  aria-label={text(en, cn)}
                  aria-pressed={value.color === id}
                  onClick={() => onChange({ ...value, color: id })}
                >
                  <span
                    className="yomni-appearance-dot"
                    style={{ background: iconAppearanceColor(id) }}
                  />
                </IconButton>
              </Tooltip>
            ))}
          </div>
          <Button
            variant="quiet"
            size="small"
            className="yomni-appearance-reset"
            onClick={() => onChange({ ...defaultIconAppearance })}
          >
            {text("Use default", "恢复默认")}
          </Button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function FolderPreview({
  value,
  name,
  caption,
}: {
  value: IconAppearance;
  name: string;
  caption: string;
}) {
  const id = "folder" + useId().replaceAll(":", "");
  const color =
    colors.find(([key]) => key === value.color)?.[1] || "var(--yomni-accent)";
  return (
    <div
      className="yomni-folder-preview"
      aria-hidden="true"
      style={{ "--folder": color } as CSSProperties}
    >
      <div className="yomni-folder-art">
        <div className="yomni-folder-orbits">
          <i />
          <i />
          <i />
        </div>
        <div className="yomni-folder-folio">
          <svg viewBox="0 0 150 116" className="yomni-folder-back">
            <defs>
              <linearGradient id={id} x1="0" y1="0" x2=".85" y2="1">
                <stop stopColor="white" stopOpacity=".42" />
                <stop offset=".65" stopColor="white" stopOpacity="0" />
                <stop offset="1" stopOpacity=".14" />
              </linearGradient>
            </defs>
            <path
              d="M6 94V19Q6 6 20 6H51C62 6 63 19 75 19H128Q142 19 142 32V94Q142 108 128 108H20Q6 108 6 94"
              fill="currentColor"
            />
            <path
              d="M7 28V19Q7 7 20 7H51C62 7 63 20 75 20H128Q141 20 141 32V94Q141 107 128 107H20Q7 107 7 94Z"
              fill={"url(#" + id + ")"}
            />
          </svg>
          <div className="yomni-folder-leaf under" />
          <div className="yomni-folder-leaf">
            <i />
            <i />
            <i />
          </div>
          <div className="yomni-folder-front">
            <AppearanceIcon value={value} size={32} />
          </div>
        </div>
      </div>
      <h3>{name}</h3>
      <p>{caption}</p>
    </div>
  );
}
export function AppearanceShortcuts({
  value,
  onChange,
  disabled,
  label,
  locale,
}: {
  value: IconAppearance;
  onChange: (next: IconAppearance) => void;
  disabled: boolean;
  label: string;
  locale?: string;
}) {
  const ui = useUi(),
    zh = (locale ?? ui.locale).startsWith("zh");
  return (
    <div className="yomni-appearance-shortcuts">
      <div>
        <span>{zh ? "项目图标" : "Project icon"}</span>
        <div>
          {[
            "folder",
            "code",
            "brush",
            "headphones",
            "book",
            "brain",
            "image",
          ].map((key) => {
            const entry = icons.find(([id]) => id === key)!;
            const Glyph = entry[1],
              hint = entry[zh ? 3 : 2];
            return (
              <Tooltip key={key} content={hint}>
                <IconButton
                  size="small"
                  variant="quiet"
                  type="button"
                  disabled={disabled}
                  aria-label={hint}
                  aria-pressed={
                    value.icon === key ||
                    (value.icon === "auto" && key === "folder")
                  }
                  onClick={() => onChange({ ...value, icon: key })}
                >
                  <Glyph size={16} />
                </IconButton>
              </Tooltip>
            );
          })}
          <IconAppearancePicker
            value={value}
            onChange={onChange}
            disabled={disabled}
            label={label}
            locale={locale}
            triggerText={zh ? "更多" : "More"}
          />
        </div>
      </div>
      <div>
        <span>{zh ? "颜色" : "Color"}</span>
        <div>
          {["teal", "blue", "violet", "pink", "orange", "green", "slate"].map(
            (key) => {
              const entry = colors.find(([id]) => id === key)!;
              const hint = entry[zh ? 3 : 2];
              return (
                <Tooltip key={key} content={hint}>
                  <IconButton
                    type="button"
                    size="small"
                    className="yomni-color-choice"
                    disabled={disabled}
                    aria-label={hint}
                    aria-pressed={value.color === key}
                    style={
                      {
                        "--sw": entry[1],
                        background: entry[1],
                        borderRadius: "50%",
                        width: 23,
                        height: 23,
                        minHeight: 23,
                        minWidth: 23,
                        color: "white",
                      } as CSSProperties
                    }
                    onClick={() => onChange({ ...value, color: key })}
                  >
                    {value.color === key && <Check size={14} />}
                  </IconButton>
                </Tooltip>
              );
            },
          )}
        </div>
      </div>
    </div>
  );
}
