"use client";
import {
  Children,
  isValidElement,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Popover } from "radix-ui";
import { Check, ChevronsUpDown, Search, X } from "./icons.js";
import { cx, useUi } from "./provider.js";

export interface ChoiceOption {
  value: string;
  label: string;
  description?: string;
  content?: ReactNode;
  group?: string;
  keywords?: readonly string[];
  disabled?: boolean;
}
type SharedProps = {
  size?: "small" | "medium" | "large";
  label: string;
  options: readonly ChoiceOption[];
  placeholder?: string;
  emptyText?: string;
  leadingIcon?: ReactNode;
  disabled?: boolean;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  filter?: (option: ChoiceOption, query: string) => boolean;
};
export interface ComboboxProps extends Partial<SharedProps> {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  children?: ReactNode;
}
export interface MultiSelectProps extends Partial<SharedProps> {
  value?: readonly string[];
  defaultValue?: readonly string[];
  onValueChange?: (value: string[]) => void;
  children?: ReactNode;
}

function defaultFilter(option: ChoiceOption, query: string) {
  const text = [
    option.label,
    option.value,
    option.description,
    option.group,
    ...(option.keywords ?? []),
  ]
    .join(" ")
    .toLocaleLowerCase();
  return text.includes(query.trim().toLocaleLowerCase());
}

function ChoicePicker({
  size = "medium",
  label,
  options,
  placeholder,
  emptyText,
  leadingIcon,
  disabled,
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  className,
  filter = defaultFilter,
  value,
  onValueChange,
  multiple,
}: SharedProps & {
  value: string | readonly string[];
  onValueChange: (value: string | string[]) => void;
  multiple: boolean;
}) {
  const { portal, locale } = useUi();
  const id = useId();
  const fieldRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [width, setWidth] = useState(240);
  const [localOpen, setLocalOpen] = useState(defaultOpen);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const open = openProp ?? localOpen;
  const values = Array.isArray(value) ? value : value ? [value] : [];
  const selectedLabel = !multiple
    ? options.find((option) => option.value === values[0])?.label
    : undefined;
  const visible = options.filter((option) => filter(option, query));
  const enabled = visible.filter((option) => !option.disabled);
  const shown = query;
  const setOpen = (next: boolean) => {
    if (!disabled && next !== open) {
      if (openProp === undefined) setLocalOpen(next);
      onOpenChange?.(next);
      if (!next) {
        setQuery("");
        setActive(0);
      }
    }
  };
  useLayoutEffect(() => {
    const node =
      fieldRef.current?.querySelector<HTMLElement>(".yomni-choice-trigger");
    if (!node) return;
    const measure = () => setWidth(node.getBoundingClientRect().width);
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, []);
  const choose = (option: ChoiceOption) => {
    if (option.disabled) return;
    if (multiple)
      onValueChange(
        values.includes(option.value)
          ? values.filter((item) => item !== option.value)
          : [...values, option.value],
      );
    else {
      onValueChange(option.value);
      setOpen(false);
    }
    inputRef.current?.focus();
  };
  const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      setActive(
        (index) =>
          (index + (event.key === "ArrowDown" ? 1 : -1) + enabled.length) %
          (enabled.length || 1),
      );
    } else if (event.key === "Enter" && open && enabled[active]) {
      event.preventDefault();
      choose(enabled[active]);
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      setOpen(false);
    } else if (
      event.key === "Backspace" &&
      multiple &&
      !query &&
      values.length
    ) {
      onValueChange(values.slice(0, -1));
    }
  };
  let lastGroup: string | undefined;
  return (
    <Popover.Root open={open} onOpenChange={setOpen} modal={false}>
      <div
        ref={fieldRef}
        data-size={size}
        className={cx(
          "yomni-choice-field",
          multiple && "yomni-choice-multiple",
          disabled && "yomni-choice-disabled",
          className,
        )}
      >
        <label htmlFor={`${id}-input`}>{label}</label>
        <Popover.Anchor asChild>
          <div
            className={cx(
              "yomni-choice-trigger",
              selectedLabel && "yomni-choice-has-value",
            )}
            onClick={() => {
              if (!disabled) {
                inputRef.current?.focus();
                setOpen(true);
              }
            }}
          >
            {multiple &&
              values.map((item) => {
                const option = options.find(
                  (candidate) => candidate.value === item,
                );
                return (
                  <span className="yomni-choice-chip" key={item}>
                    {option?.label ?? item}
                    <button
                      type="button"
                      aria-label={`${locale === "en" ? "Remove" : "移除"} ${option?.label ?? item}`}
                      disabled={disabled}
                      onClick={(event) => {
                        event.stopPropagation();
                        onValueChange(
                          values.filter((candidate) => candidate !== item),
                        );
                      }}
                    >
                      <X size={12} />
                    </button>
                  </span>
                );
              })}
            {!multiple && (
              <span className="yomni-choice-leading-icon" aria-hidden="true">
                {leadingIcon && !query ? (
                  leadingIcon
                ) : (
                  <Search className="yomni-choice-search" size={15} />
                )}
              </span>
            )}
            <input
              ref={inputRef}
              id={`${id}-input`}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={open}
              aria-controls={`${id}-list`}
              aria-activedescendant={
                open && enabled[active]
                  ? `${id}-option-${enabled[active].value}`
                  : undefined
              }
              disabled={disabled}
              value={shown}
              placeholder={
                values.length && multiple ? "" : (selectedLabel ?? placeholder)
              }
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
                setOpen(true);
              }}
              onKeyDown={keyDown}
            />
            <ChevronsUpDown
              className="yomni-choice-chevron"
              size={15}
              aria-hidden="true"
            />
          </div>
        </Popover.Anchor>
      </div>
      <Popover.Portal container={portal ?? undefined}>
        <Popover.Content
          data-size={size}
          className={cx(
            "yomni-choice-content",
            multiple && "yomni-choice-multiple-content",
          )}
          sideOffset={5}
          align="start"
          collisionPadding={8}
          style={{ width }}
          onInteractOutside={(event) => {
            if (
              fieldRef.current &&
              (fieldRef.current.contains(event.target as Node) ||
                event.detail.originalEvent
                  .composedPath()
                  .includes(fieldRef.current))
            )
              event.preventDefault();
          }}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <div
            id={`${id}-list`}
            role="listbox"
            aria-label={label}
            aria-multiselectable={multiple || undefined}
            className="yomni-choice-list"
          >
            {visible.length ? (
              visible.map((option) => {
                const group = option.group;
                const heading = group && group !== lastGroup;
                lastGroup = group;
                return (
                  <div key={option.value}>
                    {heading && <div className="yomni-choice-group">{group}</div>}
                    <button
                      id={`${id}-option-${option.value}`}
                      type="button"
                      role="option"
                      aria-selected={values.includes(option.value)}
                      disabled={option.disabled}
                      data-active={enabled[active]?.value === option.value}
                      className="yomni-choice-option"
                      onPointerMove={() => {
                        const index = enabled.findIndex(
                          (item) => item.value === option.value,
                        );
                        if (index >= 0) setActive(index);
                      }}
                      onClick={() => choose(option)}
                    >
                      <span>
                        {option.content ?? (
                          <>
                            <strong>{option.label}</strong>
                            {option.description && (
                              <small>{option.description}</small>
                            )}
                          </>
                        )}
                      </span>
                      {values.includes(option.value) && (
                        <Check size={14} aria-hidden="true" />
                      )}
                    </button>
                  </div>
                );
              })
            ) : (
              <p className="yomni-choice-empty">
                {emptyText ?? (locale === "en" ? "No results" : "没有匹配结果")}
              </p>
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

type ChildrenProps = { children?: ReactNode; className?: string };
type InputMarkerProps = {
  placeholder?: string;
  "aria-label"?: string;
  className?: string;
};
type ItemMarkerProps = ChildrenProps & {
  value: string;
  textValue?: string;
  keywords?: readonly string[];
  disabled?: boolean;
};
export function ComboboxTrigger(_props: ChildrenProps) {
  return null;
}
export function ComboboxInput(_props: InputMarkerProps) {
  return null;
}
export function ComboboxValue(_props: {
  placeholder?: string;
  children?: ReactNode;
}) {
  return null;
}
export function ComboboxContent(_props: ChildrenProps) {
  return null;
}
export function ComboboxList(_props: ChildrenProps & { ariaLabel?: string }) {
  return null;
}
export function ComboboxGroup(_props: ChildrenProps) {
  return null;
}
export function ComboboxLabel(_props: ChildrenProps) {
  return null;
}
export function ComboboxItem(_props: ItemMarkerProps) {
  return null;
}
export function ComboboxEmpty(_props: ChildrenProps) {
  return null;
}
export function ComboboxSeparator() {
  return null;
}
export function MultiSelectTrigger(_props: ChildrenProps) {
  return null;
}
export function MultiSelectInput(_props: InputMarkerProps) {
  return null;
}
export function MultiSelectValue(_props: {
  placeholder?: string;
  children?: ReactNode;
}) {
  return null;
}
export function MultiSelectContent(_props: ChildrenProps) {
  return null;
}
export function MultiSelectList(
  _props: ChildrenProps & { ariaLabel?: string },
) {
  return null;
}
export function MultiSelectGroup(_props: ChildrenProps) {
  return null;
}
export function MultiSelectLabel(_props: ChildrenProps) {
  return null;
}
export function MultiSelectItem(_props: ItemMarkerProps) {
  return null;
}
export function MultiSelectEmpty(_props: ChildrenProps) {
  return null;
}
export function MultiSelectSeparator() {
  return null;
}

function parseChoices(children: ReactNode) {
  const result: {
    options: ChoiceOption[];
    label?: string;
    placeholder?: string;
    emptyText?: string;
  } = { options: [] };
  const walk = (nodes: ReactNode, group?: string) =>
    Children.forEach(nodes, (child) => {
      if (!isValidElement(child)) return;
      const props = child.props as Record<string, any>;
      if (child.type === ComboboxItem || child.type === MultiSelectItem) {
        result.options.push({
          value: props.value,
          label:
            props.textValue ??
            (typeof props.children === "string" ? props.children : props.value),
          content: props.children,
          keywords: props.keywords,
          disabled: props.disabled,
          group,
        });
        return;
      }
      if (child.type === ComboboxInput || child.type === MultiSelectInput) {
        result.label = props["aria-label"] ?? result.label;
        result.placeholder = props.placeholder ?? result.placeholder;
      }
      if (child.type === ComboboxValue || child.type === MultiSelectValue)
        result.placeholder ??= props.placeholder;
      if (child.type === ComboboxEmpty || child.type === MultiSelectEmpty)
        result.emptyText =
          typeof props.children === "string" ? props.children : undefined;
      if (child.type === ComboboxGroup || child.type === MultiSelectGroup) {
        let heading = group;
        Children.forEach(props.children, (item) => {
          if (
            isValidElement(item) &&
            (item.type === ComboboxLabel || item.type === MultiSelectLabel)
          )
            heading =
              typeof (item.props as ChildrenProps).children === "string"
                ? ((item.props as ChildrenProps).children as string)
                : group;
        });
        walk(props.children, heading);
      } else walk(props.children, group);
    });
  walk(children);
  return result;
}

export function Combobox({
  value,
  defaultValue = "",
  onValueChange,
  children,
  ...props
}: ComboboxProps) {
  const [internal, setInternal] = useState(defaultValue);
  const schema = parseChoices(children);
  const change = (next: string | string[]) => {
    if (typeof next !== "string") return;
    if (value === undefined) setInternal(next);
    onValueChange?.(next);
  };
  return (
    <ChoicePicker
      {...props}
      label={props.label ?? schema.label ?? "Options"}
      options={props.options ?? schema.options}
      placeholder={props.placeholder ?? schema.placeholder}
      emptyText={props.emptyText ?? schema.emptyText}
      value={value ?? internal}
      onValueChange={change}
      multiple={false}
    />
  );
}
export function MultiSelect({
  value,
  defaultValue = [],
  onValueChange,
  children,
  ...props
}: MultiSelectProps) {
  const [internal, setInternal] = useState<readonly string[]>(defaultValue);
  const schema = parseChoices(children);
  const change = (next: string | string[]) => {
    if (typeof next === "string") return;
    if (value === undefined) setInternal(next);
    onValueChange?.(next);
  };
  return (
    <ChoicePicker
      {...props}
      label={props.label ?? schema.label ?? "Options"}
      options={props.options ?? schema.options}
      placeholder={props.placeholder ?? schema.placeholder}
      emptyText={props.emptyText ?? schema.emptyText}
      value={value ?? internal}
      onValueChange={change}
      multiple
    />
  );
}
