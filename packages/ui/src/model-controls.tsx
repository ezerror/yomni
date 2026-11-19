"use client";
import { ToggleGroup, ToggleGroupItem } from "./shadcn/toggle-group.js";
import { useId, type ReactNode } from "react";
import { Select, Switch, type SelectProps } from "./primitives.js";
import { ModelButton as Button } from "./shadcn/button.js";
export { ModelButton } from "./shadcn/button.js";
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

/** shadcn/ui ToggleGroup composition, adapted to Yomni's scoped theme tokens. */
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
  return (
    <ToggleGroup
      type="single"
      aria-label={label}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next) onValueChange(next);
      }}
    >
      {options.map((option) => (
        <ToggleGroupItem
          key={option.value}
          value={option.value}
          aria-label={option.label}
        >
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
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
}) {
  return (
    <div className="yomni-model-management-row" data-model-id={id}>
      {icon}
      <button
        type="button"
        className="yomni-model-card-title"
        aria-expanded={expanded}
        onClick={onEdit}
        disabled={disabled || !onEdit}
      >
        <span>{name}</span>
        {id !== name && <small>{id}</small>}
      </button>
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
          <Button
            variant="quiet"
            size="icon"
            aria-label={editLabel ?? name}
            aria-expanded={expanded}
            disabled={disabled}
            onClick={onEdit}
          >
            <Pencil size={14} />
          </Button>
        )}
      </div>
    </div>
  );
}

/** A compact connection item shared by model directories and provider settings. */
export function ModelConnectionItem({
  name,
  icon,
  count,
  selected,
  status = "configured",
  locale = "en",
  onSelect,
  disabled,
}: {
  name: string;
  icon: ReactNode;
  count: number;
  selected: boolean;
  status?: "configured" | "connected" | "signed-out" | "disabled";
  locale?: "en" | "zh";
  onSelect(): void;
  disabled?: boolean;
}) {
  const state =
    locale === "zh"
      ? {
          configured: "已配置",
          connected: "已连接",
          "signed-out": "需要登录",
          disabled: "已停用",
        }
      : {
          configured: "Configured",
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
        <small>
          {count}
          {locale === "zh" ? " 个模型" : count === 1 ? " model" : " models"}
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
