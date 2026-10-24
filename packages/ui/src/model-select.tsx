"use client";

import type { ChatModelOption } from "./model-selector.js";
import { Combobox } from "./choices.js";
import { useUi } from "./provider.js";

export interface ModelSelectProps {
  label: string;
  models: readonly ChatModelOption[];
  value: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  emptyText?: string;
  disabled?: boolean;
  className?: string;
}

/** Searchable model field for forms; the chat toolbar uses ModelSelector. */
export function ModelSelect({
  label,
  models,
  value,
  onValueChange,
  placeholder,
  emptyText,
  disabled,
  className,
}: ModelSelectProps) {
  const { locale } = useUi();
  return (
    <Combobox
      size="small"
      label={label}
      value={value}
      onValueChange={onValueChange}
      placeholder={placeholder ?? (locale === "en" ? "Search or choose a model" : "搜索或选择模型")}
      emptyText={emptyText ?? (locale === "en" ? "No models available" : "没有可用模型")}
      disabled={disabled}
      className={className}
      options={models.map((model) => ({
        value: model.id,
        label: model.label,
        description: model.provider,
        keywords: [model.id],
        disabled: model.disabled,
        content: (
          <span className="mu-model-select-option">
            {model.icon && <span className="mu-model-select-icon" aria-hidden="true">{model.icon}</span>}
            <span><strong>{model.label}</strong><small>{model.provider}</small></span>
          </span>
        ),
      }))}
    />
  );
}
