"use client";
import {
  forwardRef,
  useId,
  useRef,
  useState,
  useEffect,
  type ReactNode,
  type ReactElement,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import {
  Select as RSelect,
  RadioGroup,
  Switch as RSwitch,
  Dialog as RDialog,
  DropdownMenu,
  Tooltip as RTooltip,
  Collapsible,
} from "radix-ui";
import { Check, ChevronDown, ChevronUp, X, LoaderCircle } from "lucide-react";
import { cx, useUi, useLabel } from "./provider.js";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md";
  loading?: boolean;
}
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  function Button(
    {
      variant = "secondary",
      size = "md",
      loading = false,
      disabled,
      className,
      children,
      type = "button",
      ...props
    },
    ref,
  ) {
    return (
      <button
        {...props}
        ref={ref}
        type={type}
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        className={cx(
          "mu-button",
          `mu-button-${variant}`,
          `mu-size-${size}`,
          className,
        )}
      >
        {loading && <LoaderCircle className="mu-spin" size={15} aria-hidden />}
        {children}
      </button>
    );
  },
);
export type IconButtonProps = ButtonProps & { "aria-label": string };
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(
  function IconButton({ className, ...props }, ref) {
    return (
      <Button
        {...props}
        ref={ref}
        className={cx("mu-icon-button", className)}
      />
    );
  },
);
export interface TextFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  hint?: ReactNode;
  error?: string;
}
export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(
  function TextField(
    { label, hint, error, id: given, className, ...props },
    ref,
  ) {
    const auto = useId(),
      id = given ?? auto;
    const described =
      [props["aria-describedby"], hint || error ? `${id}-help` : null]
        .filter(Boolean)
        .join(" ") || undefined;
    return (
      <div className={cx("mu-field", className)}>
        <label htmlFor={id}>{label}</label>
        <input
          {...props}
          id={id}
          ref={ref}
          className="mu-input"
          aria-invalid={error ? true : props["aria-invalid"]}
          aria-describedby={described}
        />
        {(hint || error) && (
          <div
            id={`${id}-help`}
            className={error ? "mu-error" : "mu-hint"}
            role={error ? "alert" : undefined}
          >
            {error || hint}
          </div>
        )}
      </div>
    );
  },
);
export interface TextAreaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label: string;
  hint?: ReactNode;
  error?: string;
}
export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(
  function TextArea(
    { label, hint, error, id: given, className, ...props },
    ref,
  ) {
    const auto = useId(),
      id = given ?? auto;
    return (
      <div className={cx("mu-field", className)}>
        <label htmlFor={id}>{label}</label>
        <textarea
          {...props}
          ref={ref}
          id={id}
          className="mu-input"
          aria-invalid={error ? true : props["aria-invalid"]}
          aria-describedby={
            [props["aria-describedby"], hint || error ? `${id}-help` : null]
              .filter(Boolean)
              .join(" ") || undefined
          }
        />
        {(hint || error) && (
          <div
            id={`${id}-help`}
            className={error ? "mu-error" : "mu-hint"}
            role={error ? "alert" : undefined}
          >
            {error || hint}
          </div>
        )}
      </div>
    );
  },
);
export interface Option {
  value: string;
  label: string;
  disabled?: boolean;
}
export interface SelectProps {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  options: readonly Option[];
  placeholder?: string;
  disabled?: boolean;
  id?: string;
  name?: string;
}
export function Select({
  label,
  value,
  onValueChange,
  options,
  placeholder,
  disabled,
  id,
  name,
}: SelectProps) {
  const { portal } = useUi();
  return (
    <RSelect.Root
      value={value}
      onValueChange={onValueChange}
      disabled={disabled}
      name={name}
    >
      <RSelect.Trigger id={id} className="mu-select-trigger" aria-label={label}>
        <RSelect.Value placeholder={placeholder} />
        <RSelect.Icon>
          <ChevronDown size={14} />
        </RSelect.Icon>
      </RSelect.Trigger>
      <RSelect.Portal container={portal ?? undefined}>
        <RSelect.Content
          className="mu-select-content"
          position="popper"
          sideOffset={6}
          collisionPadding={12}
        >
          <RSelect.ScrollUpButton className="mu-select-scroll">
            <ChevronUp size={14} />
          </RSelect.ScrollUpButton>
          <RSelect.Viewport>
            {options.map((o) => (
              <RSelect.Item
                key={o.value}
                value={o.value}
                disabled={o.disabled}
                className="mu-select-item"
              >
                <RSelect.ItemText>{o.label}</RSelect.ItemText>
                <RSelect.ItemIndicator>
                  <Check size={14} />
                </RSelect.ItemIndicator>
              </RSelect.Item>
            ))}
          </RSelect.Viewport>
          <RSelect.ScrollDownButton className="mu-select-scroll">
            <ChevronDown size={14} />
          </RSelect.ScrollDownButton>
        </RSelect.Content>
      </RSelect.Portal>
    </RSelect.Root>
  );
}
export interface SegmentedControlProps {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  options: readonly Option[];
  disabled?: boolean;
}
export function SegmentedControl({
  label,
  value,
  onValueChange,
  options,
  disabled,
}: SegmentedControlProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({
    left: 0,
    width: 0,
    visible: false,
  });
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      const item = node.querySelector<HTMLElement>('[data-state="checked"]');
      if (item)
        setPosition({
          left: item.offsetLeft,
          width: item.offsetWidth,
          visible: true,
        });
      else setPosition((p) => ({ ...p, visible: false }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [value, options]);
  return (
    <RadioGroup.Root
      className="mu-segment"
      aria-label={label}
      value={value}
      onValueChange={onValueChange}
      disabled={disabled}
      ref={ref}
      orientation="horizontal"
    >
      <span
        aria-hidden
        className="mu-segment-indicator"
        style={{
          left: position.left,
          width: position.width,
          opacity: position.visible ? 1 : 0,
        }}
      />
      {options.map((o) => (
        <RadioGroup.Item
          key={o.value}
          value={o.value}
          disabled={o.disabled}
          className="mu-segment-item"
        >
          {o.label}
        </RadioGroup.Item>
      ))}
    </RadioGroup.Root>
  );
}
export interface SwitchProps {
  label: string;
  checked: boolean;
  onCheckedChange: (value: boolean) => void;
  disabled?: boolean;
  id?: string;
  name?: string;
}
export function Switch({ label, ...props }: SwitchProps) {
  return (
    <RSwitch.Root {...props} aria-label={label} className="mu-switch">
      <RSwitch.Thumb className="mu-switch-thumb" />
    </RSwitch.Root>
  );
}
export interface DialogProps {
  title: string;
  description: string;
  trigger?: ReactElement;
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  footer?: ReactNode;
}
export function Dialog({
  title,
  description,
  trigger,
  children,
  open,
  onOpenChange,
  footer,
}: DialogProps) {
  const { portal } = useUi(),
    t = useLabel();
  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      {trigger && <RDialog.Trigger asChild>{trigger}</RDialog.Trigger>}
      <RDialog.Portal container={portal ?? undefined}>
        <RDialog.Overlay className="mu-overlay" />
        <RDialog.Content className="mu-dialog">
          <header className="mu-dialog-header">
            <div>
              <RDialog.Title className="mu-dialog-title">{title}</RDialog.Title>
              <RDialog.Description className="mu-hint">
                {description}
              </RDialog.Description>
            </div>
            <RDialog.Close asChild>
              <IconButton variant="ghost" aria-label={t("关闭", "Close")}>
                <X size={17} />
              </IconButton>
            </RDialog.Close>
          </header>
          <div className="mu-dialog-body">{children}</div>
          {footer && <footer className="mu-dialog-footer">{footer}</footer>}
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}
export interface MenuItem {
  id: string;
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  danger?: boolean;
}
export function Menu({
  trigger,
  items,
  label,
}: {
  trigger: ReactElement;
  items: readonly MenuItem[];
  label: string;
}) {
  const { portal } = useUi();
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal container={portal ?? undefined}>
        <DropdownMenu.Content
          aria-label={label}
          className="mu-menu"
          sideOffset={6}
          collisionPadding={12}
        >
          {items.map((i) => (
            <DropdownMenu.Item
              key={i.id}
              disabled={i.disabled}
              onSelect={i.onSelect}
              className={cx("mu-menu-item", i.danger && "mu-danger")}
            >
              {i.label}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
export function Tooltip({
  label,
  children,
}: {
  label: string;
  children: ReactElement;
}) {
  const { portal } = useUi();
  return (
    <RTooltip.Provider delayDuration={350}>
      <RTooltip.Root>
        <RTooltip.Trigger asChild>{children}</RTooltip.Trigger>
        <RTooltip.Portal container={portal ?? undefined}>
          <RTooltip.Content className="mu-tooltip" sideOffset={7}>
            {label}
            <RTooltip.Arrow className="mu-tooltip-arrow" />
          </RTooltip.Content>
        </RTooltip.Portal>
      </RTooltip.Root>
    </RTooltip.Provider>
  );
}
export interface DisclosureProps {
  title: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}
export function Disclosure({
  title,
  children,
  defaultOpen = false,
  open,
  onOpenChange,
}: DisclosureProps) {
  return (
    <Collapsible.Root
      defaultOpen={defaultOpen}
      open={open}
      onOpenChange={onOpenChange}
      className="mu-disclosure"
    >
      <Collapsible.Trigger className="mu-disclosure-trigger">
        <span>{title}</span>
        <ChevronDown size={15} />
      </Collapsible.Trigger>
      <Collapsible.Content className="mu-disclosure-content">
        <div>{children}</div>
      </Collapsible.Content>
    </Collapsible.Root>
  );
}
export function Badge({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: "neutral" | "success" | "warning" | "danger";
}) {
  return <span className={`mu-badge mu-tone-${tone}`}>{children}</span>;
}
