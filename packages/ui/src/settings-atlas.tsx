"use client";
import { useState, type HTMLAttributes, type ReactNode } from "react";
import { cx, useLabel } from "./provider.js";
import { Tide } from "./workspace-motion.js";
import { YomniLogo } from "./yomni-logo.js";
import {
  AppWindow,
  Network,
  Server,
  Lock,
  Search,
  SquareTerminal,
  MousePointer2,
  Check,
} from "./icons.js";

export function SettingsPreview({
  children,
  className,
  wave,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { wave?: boolean }) {
  return (
    <div className={cx("atlas-hero", className)} {...rest}>
      {wave && <Tide live ribbon />}
      {children}
    </div>
  );
}

export function NotificationPreview({
  title,
  message,
}: {
  title: string;
  message: string;
}) {
  const t = useLabel();
  return (
    <SettingsPreview className="atlas-notice" wave>
      <div className="atlas-banner" role="status">
        <YomniLogo width={32} height={32} />
        <div>
          <b>{title}</b>
          <span>{message}</span>
        </div>
        <small>{t("现在", "Now")}</small>
      </div>
    </SettingsPreview>
  );
}

export function ConnectionPreview({
  via,
  target,
  status,
  state,
}: {
  via?: string;
  target: string;
  status: string;
  state: "idle" | "busy" | "success" | "error";
}) {
  return (
    <SettingsPreview className="atlas-route" data-state={state}>
      <div>
        <i>
          <AppWindow size={21} />
        </i>
        <span>Yomni</span>
      </div>
      <u />
      {via && (
        <>
          <div>
            <i>
              <Network size={21} />
            </i>
            <span>{via}</span>
          </div>
          <u />
        </>
      )}
      <div>
        <i>
          <Server size={21} />
        </i>
        <span>{target}</span>
      </div>
      <small role={state === "error" ? "alert" : "status"}>{status}</small>
    </SettingsPreview>
  );
}

export function BrowserPreview({ start }: { start: string }) {
  const t = useLabel();
  let site = t("起始页", "Start page");
  try {
    site = new URL(start).hostname || site;
  } catch {
    /* Only show a parsed host in the preview. */
  }
  return (
    <SettingsPreview className="atlas-browser">
      <div className="atlas-mini" aria-hidden>
        <div>
          <i />
          <i />
          <i />
          <span>
            <Lock size={12} />
            {site}
          </span>
        </div>
        <YomniLogo width={38} height={38} />
        <div>
          <Search size={12} />
          {t("搜索或输入网址", "Search or enter an address")}
        </div>
      </div>
    </SettingsPreview>
  );
}

export function TerminalPreview({
  shell,
  font,
  size,
  spacing,
}: {
  shell: string;
  font: string;
  size: number;
  spacing: number;
}) {
  return (
    <SettingsPreview
      className="atlas-term"
      style={{
        fontFamily: font || "monospace",
        fontSize: Math.min(72, Math.max(6, size || 14)),
        lineHeight: Math.max(0.5, Math.min(3, spacing || 1.5)),
      }}
    >
      <div>
        <SquareTerminal size={16} />
        {shell}
      </div>
      <b>~/yomni</b> <em>main</em> <span>›</span> npm run dev
      <br />
      <b>✓</b> Ready in 356 ms
      <br />
      <span>›</span> <i />
    </SettingsPreview>
  );
}

export function MediaPreview({
  icon,
  provider,
  model,
  variation = 0,
}: {
  icon: ReactNode;
  provider: string;
  model: string;
  variation?: number;
}) {
  return (
    <SettingsPreview className="atlas-images">
      <div>
        {icon}
        <strong>{provider}</strong>
        <small>{model}</small>
      </div>
      <div key={model} className="atlas-prints" aria-hidden>
        {[3, 2, 4].map((i) => (
          <span
            className={"atlas-wall" + (1 + ((i + Math.abs(variation)) % 6))}
            key={i}
          />
        ))}
      </div>
    </SettingsPreview>
  );
}
export function WindowScopePreview({
  desktop,
  foreground,
}: {
  desktop: boolean;
  foreground: boolean;
}) {
  const t = useLabel();
  return (
    <SettingsPreview className="atlas-computer">
      <div aria-hidden className={cx("atlas-desktop", desktop && "all")}>
        <div />
        <div />
        <MousePointer2 size={16} />
      </div>
      <small>
        {desktop
          ? t("整个桌面", "Entire desktop")
          : t("仅指定窗口", "Selected windows")}{" "}
        ·{" "}
        {foreground
          ? t("允许前台输入", "Foreground input")
          : t("后台操作", "Background only")}
      </small>
    </SettingsPreview>
  );
}

export function SettingsChoices({
  options,
  selected,
  onToggle,
  label,
  disabled,
}: {
  options: readonly { value: string; label: string; icon?: ReactNode }[];
  selected: readonly string[];
  onToggle: (value: string, next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <div className="atlas-engines" role="group" aria-label={label}>
      {options.map(({ value, label: name, icon }) => {
        const checked = selected.includes(value);
        return (
          <button
            type="button"
            disabled={disabled}
            aria-pressed={checked}
            onClick={() => onToggle(value, !checked)}
            key={value}
          >
            <i aria-hidden data-logo={icon ? true : undefined}>
              {icon ?? name[0]}
            </i>
            {name}
            {checked && <Check size={15} />}
          </button>
        );
      })}
    </div>
  );
}

export function StoragePreview({
  title,
  total,
  segments,
  actions,
}: {
  title: string;
  total: string;
  segments: readonly {
    id: string;
    label: string;
    value: number;
    formattedValue: string;
  }[];
  actions?: ReactNode;
}) {
  const [hover, setHover] = useState<string>(),
    selected = segments.find((s) => s.id === hover);
  const events = (id: string) => ({
    onPointerEnter: () => setHover(id),
    onPointerLeave: () => setHover(undefined),
    onFocus: () => setHover(id),
    onBlur: () => setHover(undefined),
    onClick: () => setHover(hover === id ? undefined : id),
  });
  return (
    <SettingsPreview className="atlas-storage">
      <div className="atlas-line">
        <div>
          <small>{selected?.label ?? title}</small>
          <strong>{selected?.formattedValue ?? total}</strong>
        </div>
        {actions}
      </div>
      <div className="atlas-meter" aria-hidden>
        {segments.map((s) => (
          <button
            tabIndex={-1}
            key={s.id}
            type="button"
            {...events(s.id)}
            style={{
              flex: s.value,
              opacity: !selected || selected === s ? 1 : 0.34,
            }}
          />
        ))}
      </div>
      <div className="atlas-legend">
        {segments.map((s) => (
          <button type="button" key={s.id} {...events(s.id)}>
            <i />
            {s.label}
            <small>{s.formattedValue}</small>
          </button>
        ))}
      </div>
    </SettingsPreview>
  );
}

export function SettingsEntry({
  icon,
  title,
  meta,
  actions,
  onOpen,
  disabled,
}: {
  icon: ReactNode;
  title: string;
  meta: ReactNode;
  actions: ReactNode;
  onOpen: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="atlas-machine">
      <button type="button" disabled={disabled} onClick={onOpen}>
        <i aria-hidden>{icon}</i>
        <div>
          <b>{title}</b>
          <small>{meta}</small>
        </div>
      </button>
      {actions}
    </div>
  );
}

/** Direct editing stays available alongside the two pointer targets. */
export function SettingsStepper({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  unit,
  disabled,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (next: string) => void;
  unit?: string;
  disabled?: boolean;
}) {
  const text = useLabel();
  const [draft, setDraft] = useState<string | null>(null);
  const number = Number.isFinite(value) ? value : min;
  function adjust(sign: number) {
    setDraft(null);
    onChange(
      String(
        Math.min(max, Math.max(min, Number((number + sign * step).toFixed(8)))),
      ),
    );
  }
  return (
    <div className="atlas-step">
      <button
        type="button"
        disabled={disabled || number <= min}
        aria-label={text("减少", "Decrease ") + label}
        onClick={() => adjust(-1)}
      >
        −
      </button>
      <input
        type="number"
        value={draft ?? number}
        disabled={disabled}
        min={min}
        max={max}
        step={step}
        aria-label={label}
        onChange={(e) => {
          const el = e.currentTarget;
          setDraft(el.value);
          if (el.value && el.validity.valid) onChange(el.value);
        }}
        onBlur={() => setDraft(null)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
      />
      {unit && <span>{unit}</span>}
      <button
        type="button"
        disabled={disabled || number >= max}
        aria-label={text("增加", "Increase ") + label}
        onClick={() => adjust(1)}
      >
        +
      </button>
    </div>
  );
}
