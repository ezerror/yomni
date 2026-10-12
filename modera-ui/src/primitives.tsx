"use client";
import { Tooltip, hasTextLabel } from "./tooltip.js";
import { forwardRef, useId, useRef, useState, type ButtonHTMLAttributes, type ForwardedRef, type InputHTMLAttributes, type PointerEvent, type TextareaHTMLAttributes, type ReactNode } from "react";
import { Popover, Select as RSelect, Switch as RSwitch } from "radix-ui";
import { Check, ChevronDown, LoaderCircle, SelectedIconProvider } from "./icons.js";
import { motion } from "motion/react";
import { cx, useUi } from "./provider.js";
import { useUiReducedMotion as useReducedMotion } from "./provider.js";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> { variant?: "default" | "primary" | "secondary" | "quiet" | "ghost" | "outline"; size?: "default" | "small" | "large" | "icon" | "sm" | "md" | "lg"; loading?: boolean; ripple?: boolean; }
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({ variant = "default", size = "default", loading, ripple, disabled, className, type = "button", children, onPointerDown, title, ...props }, ref) {
  const [waves, setWaves] = useState<{ id: number; x: number; y: number; size: number }[]>([]);
  const nextWave = useRef(0);
  const reduced = useReducedMotion();
  const press = (event: PointerEvent<HTMLButtonElement>) => {
    if (ripple && !disabled && !loading && !reduced) {
      const bounds = event.currentTarget.getBoundingClientRect();
      setWaves((current) => [...current, { id: nextWave.current++, x: event.clientX - bounds.left, y: event.clientY - bounds.top, size: Math.max(bounds.width, bounds.height) * 2 }]);
    }
    onPointerDown?.(event);
  };
  const button = <button {...props} ref={ref} type={type} disabled={disabled || loading} aria-label={props["aria-label"] ?? title} aria-busy={loading || undefined} onPointerDown={press} className={cx("mu-button", `mu-button-${variant}`, `mu-button-${size}`, ripple && "mu-button-ripple", className)}>{loading && <LoaderCircle size={14} className="mu-spin" aria-hidden />}{props["aria-pressed"] === undefined ? children : <SelectedIconProvider active={props["aria-pressed"] === true || props["aria-pressed"] === "true"}>{children}</SelectedIconProvider>}{waves.map((wave) => <span key={wave.id} className="mu-button-wave" style={{ left: wave.x, top: wave.y, width: wave.size, height: wave.size }} onAnimationEnd={() => setWaves((current) => current.filter((item) => item.id !== wave.id))} aria-hidden="true" />)}</button>;
  return title && (size === "icon" || !hasTextLabel(children)) ? <Tooltip content={title}>{button}</Tooltip> : button;
});
export type IconButtonProps = ButtonProps & { "aria-label": string };
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton({ className, ...props }, ref) { return <Button {...props} ref={ref} className={cx("mu-icon-button", className)} />; });

export interface InputSuggestion { value: string | number; label?: string; }
export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "onChange"> { label: string; onChange?: (value: string) => void; hint?: string; unit?: string; unitWidth?: "compact" | "full"; hideLabel?: boolean; error?: string | boolean; success?: boolean; leftIcon?: ReactNode; rightIcon?: ReactNode; reserveErrorLine?: boolean; suggestions?: readonly (InputSuggestion | string | number)[]; }
export const Input = forwardRef<HTMLInputElement, InputProps>(function Input({ label, onChange, hint, unit, unitWidth = "compact", hideLabel, error, success, leftIcon, rightIcon, reserveErrorLine, suggestions, className, id: given, ...props }, ref) {
  const auto = useId(), id = given ?? auto;
  if (suggestions?.length) return <SuggestedInput label={label} onChange={onChange} hint={hint} unit={unit} unitWidth={unitWidth} hideLabel={hideLabel} error={error} success={success} leftIcon={leftIcon} rightIcon={rightIcon} reserveErrorLine={reserveErrorLine} suggestions={suggestions} className={className} id={id} inputRef={ref} {...props} />;
  const errorText = typeof error === "string" ? error : undefined;
  const input = <div className={cx("mu-input-shell", error && "mu-input-error", success && !error && "mu-input-success", unit && "mu-input-unit-wrap", unit && unitWidth === "full" && "mu-input-unit-full")}>
    {leftIcon && <span className="mu-input-icon" aria-hidden="true">{leftIcon}</span>}
    <input {...props} id={id} ref={ref} list={suggestions?.length ? `${id}-suggestions` : props.list} className="mu-input" onChange={(event) => onChange?.(event.currentTarget.value)} aria-invalid={Boolean(error) || undefined} aria-describedby={errorText ? `${id}-error` : props["aria-describedby"]} />
    {success && !error ? <Check size={15} className="mu-input-status" aria-hidden="true" /> : rightIcon ? <span className="mu-input-right">{rightIcon}</span> : null}
    {unit && <span className="mu-input-unit" aria-hidden="true">{unit}</span>}
  </div>;
  return <div className={cx("mu-field", className)}><label className={hideLabel ? "mu-visually-hidden" : undefined} htmlFor={id}>{label}</label>{input}{suggestions?.length && <datalist id={`${id}-suggestions`}>{suggestions.map((item) => { const suggestion = typeof item === "object" ? item : { value: item }; return <option key={suggestion.value} value={suggestion.value} label={"label" in suggestion ? suggestion.label : undefined} />; })}</datalist>}{hint && !errorText && <small>{hint}</small>}{errorText ? <small id={`${id}-error`} role="alert" className="mu-field-error">{errorText}</small> : reserveErrorLine && <small className="mu-field-reserved" aria-hidden="true">&nbsp;</small>}</div>;
});
function SuggestedInput({ suggestions = [], onChange, inputRef, onFocus, onKeyDown, ...props }: InputProps & { inputRef: ForwardedRef<HTMLInputElement> }) {
  const { portal, locale } = useUi();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [width, setWidth] = useState(240);
  const options = suggestions.map((item) => typeof item === "object" ? item : { value: item });
  const visible = options.filter((item) => `${item.value} ${"label" in item ? item.label : ""}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  const choose = (value: string | number) => { onChange?.(String(value)); setOpen(false); setQuery(""); };
  return <Popover.Root open={open} onOpenChange={(next) => { if (next) setOpen(true); }} modal={false}><Popover.Anchor asChild><div className="mu-input-suggestion-anchor" onPointerDown={(event) => setWidth(event.currentTarget.getBoundingClientRect().width)}><Input {...props} ref={inputRef} onChange={(value) => { onChange?.(value); setQuery(value); setActive(0); setOpen(true); }} onFocus={(event) => { setWidth(event.currentTarget.closest(".mu-input-suggestion-anchor")?.getBoundingClientRect().width ?? 240); setQuery(""); setOpen(true); onFocus?.(event); }} onKeyDown={(event) => { if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setOpen(true); setActive((current) => (current + (event.key === "ArrowDown" ? 1 : -1) + visible.length) % (visible.length || 1)); } else if (event.key === "Enter" && open && visible[active]) { event.preventDefault(); choose(visible[active].value); } else if (event.key === "Escape") setOpen(false); onKeyDown?.(event); }} /></div></Popover.Anchor><Popover.Portal container={portal ?? undefined}><Popover.Content className="mu-input-suggestion-content" sideOffset={5} align="start" collisionPadding={8} style={{ width }} onPointerDownOutside={() => setOpen(false)} onEscapeKeyDown={() => setOpen(false)} onOpenAutoFocus={(event) => event.preventDefault()} onCloseAutoFocus={(event) => event.preventDefault()}><div role="listbox" aria-label={props.label}>{visible.length ? visible.map((option, index) => <button key={option.value} type="button" role="option" aria-selected={String(props.value) === String(option.value)} data-active={index === active} className="mu-input-suggestion-option" onPointerMove={() => setActive(index)} onClick={() => choose(option.value)}><strong>{option.value}</strong>{"label" in option && <small>{option.label}</small>}</button>) : <p className="mu-choice-empty">{locale === "en" ? "No suggestions" : "没有匹配建议"}</p>}</div></Popover.Content></Popover.Portal></Popover.Root>;
}
export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> { label: string; hint?: string; hideLabel?: boolean; }
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea({ label, hint, hideLabel, className, id: given, ...props }, ref) {
  const auto = useId(), id = given ?? auto;
  return <div className={cx("mu-field", className)}><label className={hideLabel ? "mu-visually-hidden" : undefined} htmlFor={id}>{label}</label><textarea {...props} id={id} ref={ref} className="mu-input mu-textarea" />{hint && <small>{hint}</small>}</div>;
});

export interface SelectOption { value: string; label: string; description?: string; icon?: ReactNode; disabled?: boolean; }
export interface SelectProps { label?: string; value?: string; defaultValue?: string; onValueChange?: (value: string) => void; options?: readonly SelectOption[]; children?: ReactNode; placeholder?: string; disabled?: boolean; open?: boolean; defaultOpen?: boolean; onOpenChange?: (open: boolean) => void; width?: "full" | "compact"; className?: string; }
export function Select({ label, value, defaultValue, onValueChange, options, children, placeholder = "请选择", disabled, open, defaultOpen, onOpenChange, width = "full", className }: SelectProps) {
  const { portal } = useUi();
  return <RSelect.Root value={value} defaultValue={defaultValue} onValueChange={onValueChange} disabled={disabled} open={open} defaultOpen={defaultOpen} onOpenChange={onOpenChange}>
    {children ?? <>
    <RSelect.Trigger className={cx("mu-select-trigger", width === "compact" && "mu-select-trigger-compact", className)} aria-label={label}><RSelect.Value placeholder={placeholder} /><RSelect.Icon><ChevronDown size={15} aria-hidden /></RSelect.Icon></RSelect.Trigger>
    <RSelect.Portal container={portal ?? undefined}><RSelect.Content className="mu-select-content" position="popper" sideOffset={5} collisionPadding={8}>
      <RSelect.Viewport>{options?.map((option) => <RSelect.Item key={option.value} value={option.value} disabled={option.disabled} className="mu-select-item"><RSelect.ItemText><span className="mu-select-item-label">{option.icon && <span className="mu-select-item-icon" aria-hidden>{option.icon}</span>}{option.label}</span></RSelect.ItemText>{option.description && <small>{option.description}</small>}<RSelect.ItemIndicator><Check size={14} aria-hidden /></RSelect.ItemIndicator></RSelect.Item>)}</RSelect.Viewport>
    </RSelect.Content></RSelect.Portal>
    </>}
  </RSelect.Root>;
}
export function SelectTrigger({ children, className, ...props }: { children: ReactNode; className?: string; "aria-label"?: string }) { return <RSelect.Trigger {...props} className={cx("mu-select-trigger", className)}>{children}<RSelect.Icon><ChevronDown size={15} aria-hidden /></RSelect.Icon></RSelect.Trigger>; }
export function SelectValue({ placeholder, className }: { placeholder?: string; className?: string }) { return <RSelect.Value placeholder={placeholder} className={className} />; }
export function SelectContent({ children, className }: { children: ReactNode; className?: string }) { const { portal } = useUi(); return <RSelect.Portal container={portal ?? undefined}><RSelect.Content className={cx("mu-select-content", className)} position="popper" sideOffset={5} collisionPadding={8}><RSelect.Viewport>{children}</RSelect.Viewport></RSelect.Content></RSelect.Portal>; }
export function SelectItem({ value, children, disabled, className }: { value: string; children: ReactNode; disabled?: boolean; className?: string }) { return <RSelect.Item value={value} disabled={disabled} className={cx("mu-select-item", className)}><RSelect.ItemText>{children}</RSelect.ItemText><RSelect.ItemIndicator><Check size={14} aria-hidden /></RSelect.ItemIndicator></RSelect.Item>; }
export interface SwitchProps { label: string; checked: boolean; onCheckedChange: (checked: boolean) => void; disabled?: boolean; id?: string; showLabel?: boolean; }
export function Switch({ label, checked, onCheckedChange, disabled, id: givenId, showLabel = false }: SwitchProps) {
  const [pressed, setPressed] = useState(false);
  const reduced = useReducedMotion();
  const autoId = useId(), id = givenId ?? autoId;
  const control = <RSwitch.Root id={id} aria-label={label} checked={checked} onCheckedChange={onCheckedChange} disabled={disabled} className="mu-switch" onPointerDown={() => setPressed(true)} onPointerUp={() => setPressed(false)} onPointerCancel={() => setPressed(false)} onPointerLeave={() => setPressed(false)} onBlur={() => setPressed(false)}>
    <RSwitch.Thumb asChild><motion.span className="mu-switch-thumb" animate={{ scaleX: pressed && !disabled && !reduced ? 1.18 : 1, x: checked ? 18 : 0 }} transition={reduced ? { duration: 0 } : { type: "spring", stiffness: 650, damping: 40, mass: .7 }} /></RSwitch.Thumb>
  </RSwitch.Root>;
  return showLabel ? <span className="mu-switch-with-label">{control}<label htmlFor={id}>{label}</label></span> : control;
}
export interface ToggleRowProps extends SwitchProps { description?: ReactNode; className?: string; }
export function ToggleRow({ label, description, className, ...props }: ToggleRowProps) {
  const auto = useId(), id = props.id ?? auto;
  return <div className={cx("mu-toggle-row", className)}><div><label htmlFor={id}>{label}</label>{description && <small>{description}</small>}</div><Switch {...props} id={id} label={label} /></div>;
}
