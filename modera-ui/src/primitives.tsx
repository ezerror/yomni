"use client";
import { forwardRef, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type PointerEvent, type TextareaHTMLAttributes, type ReactNode } from "react";
import { Select as RSelect, Switch as RSwitch } from "radix-ui";
import { Check, ChevronDown, LoaderCircle } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { cx, useUi } from "./provider.js";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> { variant?: "default" | "primary" | "secondary" | "quiet" | "ghost" | "outline"; size?: "default" | "small" | "large" | "icon" | "sm" | "md" | "lg"; loading?: boolean; ripple?: boolean; }
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({ variant = "default", size = "default", loading, ripple, disabled, className, type = "button", children, onPointerDown, ...props }, ref) {
  const [waves, setWaves] = useState<{ id: number; x: number; y: number; size: number }[]>([]);
  const nextWave = useRef(0);
  const press = (event: PointerEvent<HTMLButtonElement>) => {
    if (ripple && !disabled && !loading && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const bounds = event.currentTarget.getBoundingClientRect();
      setWaves((current) => [...current, { id: nextWave.current++, x: event.clientX - bounds.left, y: event.clientY - bounds.top, size: Math.max(bounds.width, bounds.height) * 2 }]);
    }
    onPointerDown?.(event);
  };
  return <button {...props} ref={ref} type={type} disabled={disabled || loading} aria-busy={loading || undefined} onPointerDown={press} className={cx("mu-button", `mu-button-${variant}`, `mu-button-${size}`, ripple && "mu-button-ripple", className)}>{loading && <LoaderCircle size={14} className="mu-spin" aria-hidden />}{children}{waves.map((wave) => <span key={wave.id} className="mu-button-wave" style={{ left: wave.x, top: wave.y, width: wave.size, height: wave.size }} onAnimationEnd={() => setWaves((current) => current.filter((item) => item.id !== wave.id))} aria-hidden="true" />)}</button>;
});
export type IconButtonProps = ButtonProps & { "aria-label": string };
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton({ className, ...props }, ref) { return <Button {...props} ref={ref} className={cx("mu-icon-button", className)} />; });

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "onChange"> { label: string; onChange?: (value: string) => void; hint?: string; unit?: string; hideLabel?: boolean; error?: string | boolean; success?: boolean; leftIcon?: ReactNode; rightIcon?: ReactNode; reserveErrorLine?: boolean; }
export const Input = forwardRef<HTMLInputElement, InputProps>(function Input({ label, onChange, hint, unit, hideLabel, error, success, leftIcon, rightIcon, reserveErrorLine, className, id: given, ...props }, ref) {
  const auto = useId(), id = given ?? auto;
  const errorText = typeof error === "string" ? error : undefined;
  const input = <div className={cx("mu-input-shell", error && "mu-input-error", success && !error && "mu-input-success", unit && "mu-input-unit-wrap")}>
    {leftIcon && <span className="mu-input-icon" aria-hidden="true">{leftIcon}</span>}
    <input {...props} id={id} ref={ref} className="mu-input" onChange={(event) => onChange?.(event.currentTarget.value)} aria-invalid={Boolean(error) || undefined} aria-describedby={errorText ? `${id}-error` : props["aria-describedby"]} />
    {success && !error ? <Check size={15} className="mu-input-status" aria-hidden="true" /> : rightIcon ? <span className="mu-input-right">{rightIcon}</span> : null}
    {unit && <span className="mu-input-unit" aria-hidden="true">{unit}</span>}
  </div>;
  return <div className={cx("mu-field", className)}><label className={hideLabel ? "mu-visually-hidden" : undefined} htmlFor={id}>{label}</label>{input}{hint && !errorText && <small>{hint}</small>}{errorText ? <small id={`${id}-error`} role="alert" className="mu-field-error">{errorText}</small> : reserveErrorLine && <small className="mu-field-reserved" aria-hidden="true">&nbsp;</small>}</div>;
});
export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> { label: string; hint?: string; hideLabel?: boolean; }
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea({ label, hint, hideLabel, className, id: given, ...props }, ref) {
  const auto = useId(), id = given ?? auto;
  return <div className={cx("mu-field", className)}><label className={hideLabel ? "mu-visually-hidden" : undefined} htmlFor={id}>{label}</label><textarea {...props} id={id} ref={ref} className="mu-input mu-textarea" />{hint && <small>{hint}</small>}</div>;
});

export interface SelectOption { value: string; label: string; description?: string; disabled?: boolean; }
export interface SelectProps { label?: string; value?: string; defaultValue?: string; onValueChange?: (value: string) => void; options?: readonly SelectOption[]; children?: ReactNode; placeholder?: string; disabled?: boolean; open?: boolean; defaultOpen?: boolean; onOpenChange?: (open: boolean) => void; width?: "full" | "compact"; className?: string; }
export function Select({ label, value, defaultValue, onValueChange, options, children, placeholder = "请选择", disabled, open, defaultOpen, onOpenChange, width = "full", className }: SelectProps) {
  const { portal } = useUi();
  return <RSelect.Root value={value} defaultValue={defaultValue} onValueChange={onValueChange} disabled={disabled} open={open} defaultOpen={defaultOpen} onOpenChange={onOpenChange}>
    {children ?? <>
    <RSelect.Trigger className={cx("mu-select-trigger", width === "compact" && "mu-select-trigger-compact", className)} aria-label={label}><RSelect.Value placeholder={placeholder} /><RSelect.Icon><ChevronDown size={15} aria-hidden /></RSelect.Icon></RSelect.Trigger>
    <RSelect.Portal container={portal ?? undefined}><RSelect.Content className="mu-select-content" position="popper" sideOffset={5} collisionPadding={8}>
      <RSelect.Viewport>{options?.map((option) => <RSelect.Item key={option.value} value={option.value} disabled={option.disabled} className="mu-select-item"><RSelect.ItemText>{option.label}</RSelect.ItemText>{option.description && <small>{option.description}</small>}<RSelect.ItemIndicator><Check size={14} aria-hidden /></RSelect.ItemIndicator></RSelect.Item>)}</RSelect.Viewport>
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
    <RSwitch.Thumb asChild><motion.span layout className="mu-switch-thumb" animate={{ scaleX: pressed && !disabled && !reduced ? 1.18 : 1 }} transition={reduced ? { duration: 0 } : { type: "spring", stiffness: 800, damping: 80, mass: 4 }} /></RSwitch.Thumb>
  </RSwitch.Root>;
  return showLabel ? <span className="mu-switch-with-label">{control}<label htmlFor={id}>{label}</label></span> : control;
}
export interface ToggleRowProps extends SwitchProps { description?: ReactNode; className?: string; }
export function ToggleRow({ label, description, className, ...props }: ToggleRowProps) {
  const auto = useId(), id = props.id ?? auto;
  return <div className={cx("mu-toggle-row", className)}><div><label htmlFor={id}>{label}</label>{description && <small>{description}</small>}</div><Switch {...props} id={id} label={label} /></div>;
}
