"use client";
import { useId, type ReactNode } from "react";
import { Button, Select, Switch, type SelectProps } from "./primitives.js";
// Keep the existing public export as an alias of the shared Yomni button.
export { Button as ModelButton } from "./primitives.js";
import { Tooltip } from "./tooltip.js";
import { Pencil } from "./icons.js";

/** Empty values mean follow-default in model contracts; Radix reserves them for placeholders. */
export function ModelParameterSelect({
  value,
  defaultValue,
  options = [],
  onValueChange,
  ...props
}: Omit<SelectProps, "children">) {
  const id = useId();
  let emptyValue = `${id}-default`;
  while (options.some((option) => option.value === emptyValue))
    emptyValue += "-";
  return (
    <Select
      {...props}
      value={value === "" ? emptyValue : value}
      defaultValue={defaultValue === "" ? emptyValue : defaultValue}
      options={options.map((option) =>
        option.value === "" ? { ...option, value: emptyValue } : option,
      )}
      onValueChange={(next) => onValueChange?.(next === emptyValue ? "" : next)}
    />
  );
}

/** A single choice composed from shared Yomni buttons, with roving keyboard focus. */
export function ModelOptionGroup({
  label,
  value,
  options,
  onValueChange,
  disabled,
}: {
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onValueChange(value: string): void;
  disabled?: boolean | undefined;
}) {
  const tabValue = options.some((option) => option.value === value)
    ? value
    : options[0]?.value;
  return (
    <div
      className="yomni-model-option-group"
      role="group"
      aria-label={label}
      onKeyDown={(event) => {
        const buttons = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>(
            "button:not(:disabled)",
          ),
        );
        const index = buttons.indexOf(event.target as HTMLButtonElement);
        if (index < 0) return;
        const direction =
          getComputedStyle(event.currentTarget).direction === "rtl" ? -1 : 1;
        let next: number;
        switch (event.key) {
          case "Home":
            next = 0;
            break;
          case "End":
            next = buttons.length - 1;
            break;
          case "ArrowRight":
            next = index + direction;
            break;
          case "ArrowLeft":
            next = index - direction;
            break;
          case "ArrowDown":
            next = index + 1;
            break;
          case "ArrowUp":
            next = index - 1;
            break;
          default:
            return;
        }
        event.preventDefault();
        buttons[(next + buttons.length) % buttons.length]?.focus();
      }}
    >
      {options.map((option) => (
        <Button
          key={option.value}
          variant="quiet"
          size="small"
          className="yomni-model-option"
          aria-label={option.label}
          aria-pressed={option.value === value}
          data-state={option.value === value ? "on" : "off"}
          disabled={disabled}
          tabIndex={option.value === tabValue ? 0 : -1}
          onFocus={(event) => {
            const buttons =
              event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                "button",
              );
            for (const button of buttons ?? [])
              button.tabIndex = button === event.currentTarget ? 0 : -1;
          }}
          onClick={() => {
            if (option.value !== value) onValueChange(option.value);
          }}
        >
          {option.label}
        </Button>
      ))}
    </div>
  );
}

const tokenCount = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
});

export function ModelCatalogHeader({
  locale = "en",
  capabilities = false,
}: {
  locale?: "en" | "zh";
  capabilities?: boolean;
}) {
  const zh = locale === "zh";
  return (
    <div className="yomni-model-catalog-header" aria-hidden="true">
      <span>{zh ? "名称" : "Name"}</span>
      {capabilities ? (
        <span className="yomni-model-capabilities">
          {zh ? "能力" : "Capabilities"}
        </span>
      ) : (
        <>
          <span className="yomni-model-limit-context">
            {zh ? "上下文" : "Context"}
          </span>
          <span className="yomni-model-limit-output">
            {zh ? "最大输出" : "Max output"}
          </span>
        </>
      )}
      <span>{zh ? "启用" : "Enabled"}</span>
    </div>
  );
}

export function ModelCatalogLimits({
  context,
  output,
  locale = "en",
}: {
  context?: number | undefined;
  output?: number | undefined;
  locale?: "en" | "zh";
}) {
  const zh = locale === "zh";
  const fields = [
    { key: "context", name: zh ? "上下文" : "Context", value: context },
    { key: "output", name: zh ? "最大输出" : "Max output", value: output },
  ];
  return (
    <>
      {fields.map(({ key, name, value }) => {
        const label = value
          ? `${name} · ${value.toLocaleString(locale)} tokens`
          : `${name} · ${zh ? "未提供" : "Unavailable"}`;
        return (
          <Tooltip key={key} content={label}>
            <span className={`yomni-model-limit-${key}`} aria-label={label}>
              {value ? tokenCount.format(value) : "—"}
            </span>
          </Tooltip>
        );
      })}
    </>
  );
}

export function ModelManagementRow({
  id,
  name,
  icon,
  metadata,
  enabled,
  onEnabledChange,
  onEdit,
  editLabel,
  disabled,
  expanded,
  actions,
  catalog = false,
  position,
}: {
  id: string;
  name: string;
  icon?: ReactNode;
  metadata?: ReactNode;
  enabled: boolean;
  onEnabledChange(value: boolean): void;
  onEdit?: (() => void) | undefined;
  editLabel?: string | undefined;
  disabled?: boolean | undefined;
  expanded?: boolean | undefined;
  actions?: ReactNode;
  catalog?: boolean;
  position?: number;
}) {
  return (
    <div
      className="yomni-model-management-row"
      data-model-id={id}
      style={
        catalog && position !== undefined
          ? { animationDelay: Math.min(9, position) * 24 + "ms" }
          : undefined
      }
      data-catalog={catalog || undefined}
      data-enabled={enabled}
    >
      {icon}
      <Tooltip content={catalog ? id : undefined}>
        <button
          type="button"
          className="yomni-model-card-title"
          aria-expanded={expanded}
          onClick={onEdit}
          disabled={disabled || !onEdit}
        >
          <span>{name}</span>
          {id !== name && (!catalog || expanded) && <small>{id}</small>}
        </button>
      </Tooltip>
      <div className="yomni-model-management-trailing">
        {actions && (
          <div className="yomni-model-management-actions">{actions}</div>
        )}
        <div className="yomni-model-management-meta">{metadata}</div>
        <Switch
          label={name}
          checked={enabled}
          disabled={disabled}
          onCheckedChange={onEnabledChange}
        />
        {onEdit && (
          <Tooltip
            variant="studio"
            side="bottom"
            align="end"
            delay={480}
            content={catalog ? (editLabel ?? name) : undefined}
          >
            <Button
              variant="quiet"
              size="icon"
              aria-label={editLabel ?? name}
              title={catalog ? undefined : (editLabel ?? name)}
              aria-expanded={expanded}
              disabled={disabled}
              onClick={onEdit}
            >
              <Pencil size={14} strokeWidth={catalog ? 1.75 : 1.5} />
            </Button>
          </Tooltip>
        )}
      </div>
    </div>
  );
}

/** A compact connection item shared by model directories and provider settings. */
export function ModelConnectionItem({
  name,
  badge,
  icon,
  count,
  selected,
  status = "configured",
  locale = "en",
  onSelect,
  disabled,
}: {
  name: string;
  badge?: ReactNode;
  icon: ReactNode;
  count: number;
  selected: boolean;
  status?: "configured" | "unchecked" | "connected" | "signed-out" | "disabled";
  locale?: "en" | "zh";
  onSelect(): void;
  disabled?: boolean;
}) {
  const state =
    locale === "zh"
      ? {
          configured: "已配置",
          unchecked: "待检测",
          connected: "已连接",
          "signed-out": "需要登录",
          disabled: "已停用",
        }
      : {
          configured: "Configured",
          unchecked: "Not checked",
          connected: "Connected",
          "signed-out": "Sign-in required",
          disabled: "Disabled",
        };
  return (
    <Tooltip content={name}>
      <button
        type="button"
        className="yomni-model-connection-item"
        aria-pressed={selected}
        disabled={disabled}
        data-status={status}
        onClick={onSelect}
      >
        <span className="yomni-model-connection-icon" aria-hidden>
          {icon}
        </span>
        <span className="yomni-model-connection-label">{name}</span>
        {badge && <span className="yomni-model-connection-badge">{badge}</span>}
        <small
          aria-label={locale === "zh" ? `${count} 个模型` : `${count} models`}
        >
          {count}
        </small>
        <Tooltip content={state[status]}>
          <span
            className="yomni-model-connection-state"
            aria-label={state[status]}
          />
        </Tooltip>
      </button>
    </Tooltip>
  );
}

export function ModelGlyph({
  i,
  local = false,
}: {
  i: number;
  local?: boolean;
}) {
  return (
    <svg aria-hidden="true" className="studio-model-glyph" viewBox="0 0 22 22">
      {Array.from({ length: local ? 3 : 6 + (i % 5) }, (_, j) =>
        local ? (
          <path
            key={j}
            d={"M2 " + (6 + j * 4) + "l9 -4 9 4 -9 4Z"}
            fill="none"
            stroke="currentColor"
            opacity={1 - 0.25 * j}
          />
        ) : (
          <ellipse
            key={j}
            cx="11"
            cy="6.9"
            rx={2.8 + (i % 3) * 0.56}
            ry="5.2"
            transform={"rotate(" + (j * 360) / (6 + (i % 5)) + " 11 11)"}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.05"
          />
        ),
      )}
    </svg>
  );
}
