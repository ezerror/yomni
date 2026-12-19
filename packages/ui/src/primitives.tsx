"use client";
export { StudioEffort, StudioPick, StudioSearch } from "./studio-controls.js";
import { Slot } from "@radix-ui/react-slot";
import { Tooltip, hasTextLabel } from "./tooltip.js";
import { forwardRef, useEffect, useLayoutEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ForwardedRef, type InputHTMLAttributes, type PointerEvent, type TextareaHTMLAttributes, type ReactNode } from "react";
import { Popover, Select as RSelect, Switch as RSwitch } from "radix-ui";
import { Check, ChevronDown, LoaderCircle, SelectedIconProvider } from "./icons.js";
import { cx, useUi } from "./provider.js";
import { useUiReducedMotion as useReducedMotion } from "./provider.js";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> { variant?: "default" | "primary" | "secondary" | "quiet" | "ghost" | "outline"; size?: "default" | "small" | "large" | "icon" | "sm" | "md" | "lg"; loading?: boolean; ripple?: boolean; asChild?: boolean; }
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({ variant = "default", size = "default", loading, ripple, asChild = false, disabled, className, type = "button", children, onPointerDown, title, ...props }, ref) {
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
  const Comp = asChild ? Slot : "button";
  const content = props["aria-pressed"] === undefined ? children : <SelectedIconProvider active={props["aria-pressed"] === true || props["aria-pressed"] === "true"}>{children}</SelectedIconProvider>;
  const button = <Comp {...props} ref={ref} type={type} disabled={disabled || loading} aria-label={props["aria-label"] ?? title} aria-busy={loading || props["aria-busy"]} onPointerDown={press} className={cx("yomni-button", "yomni-control-button", `yomni-button-${variant}`, `yomni-button-${size}`, ripple && "yomni-button-ripple", className)}>{asChild ? children : <>{loading && <LoaderCircle size={14} className="yomni-spin" aria-hidden />}{content}{waves.map((wave) => <span key={wave.id} className="yomni-button-wave" style={{ left: wave.x, top: wave.y, width: wave.size, height: wave.size }} onAnimationEnd={() => setWaves((current) => current.filter((item) => item.id !== wave.id))} aria-hidden="true" />)}</>}</Comp>;
  return title && (size === "icon" || !hasTextLabel(children)) ? <Tooltip content={title}>{button}</Tooltip> : button;
});
export type IconButtonProps = ButtonProps & { "aria-label": string };
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton({ className, ...props }, ref) { return <Button {...props} ref={ref} className={cx("yomni-icon-button", className)} />; });

export function isImeComposing(event: Pick<KeyboardEvent, "isComposing" | "keyCode">): boolean {
  return event.isComposing || event.keyCode === 229;
}

export interface InputSuggestion {
  value: string | number;
  label?: string;
  description?: string;
  icon?: ReactNode;
  /** Optional text to complete inside the input, independently of the selected value. */
  completion?: string;
}
export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "onChange"> { label: string; onChange?: (value: string) => void; hint?: string; unit?: string; unitWidth?: "compact" | "full"; hideLabel?: boolean; error?: string | boolean; success?: boolean; leftIcon?: ReactNode; rightIcon?: ReactNode; reserveErrorLine?: boolean; suggestions?: readonly (InputSuggestion | string | number)[]; onSuggestionSelect?: (value: string) => void; onSuggestionsOpenChange?: (open: boolean) => void; onSuggestionQueryChange?: (query: string) => void; filterSuggestions?: boolean; inlineCompletion?: boolean; }
export const Input = forwardRef<HTMLInputElement, InputProps>(function Input({ label, onChange, hint, unit, unitWidth = "compact", hideLabel, error, success, leftIcon, rightIcon, reserveErrorLine, suggestions, onSuggestionSelect, onSuggestionsOpenChange, onSuggestionQueryChange, filterSuggestions, inlineCompletion, className, id: given, ...props }, ref) {
  const auto = useId(), id = given ?? auto;
  if (suggestions !== undefined) return <SuggestedInput label={label} onChange={onChange} hint={hint} unit={unit} unitWidth={unitWidth} hideLabel={hideLabel} error={error} success={success} leftIcon={leftIcon} rightIcon={rightIcon} reserveErrorLine={reserveErrorLine} suggestions={suggestions} onSuggestionSelect={onSuggestionSelect} onSuggestionsOpenChange={onSuggestionsOpenChange} onSuggestionQueryChange={onSuggestionQueryChange} filterSuggestions={filterSuggestions} inlineCompletion={inlineCompletion} className={className} id={id} inputRef={ref} {...props} />;
  const errorText = typeof error === "string" ? error : undefined;
  const describedBy = cx(props["aria-describedby"], hint && `${id}-hint`, errorText && `${id}-error`) || undefined;
  const input = <div className={cx("yomni-input-shell", error && "yomni-input-error", success && !error && "yomni-input-success", unit && "yomni-input-unit-wrap", unit && unitWidth === "full" && "yomni-input-unit-full")}>
    {leftIcon && <span className="yomni-input-icon" aria-hidden="true">{leftIcon}</span>}
    <input {...props} id={id} ref={ref} list={props.list} className="yomni-input yomni-control-input" onChange={(event) => onChange?.(event.currentTarget.value)} aria-invalid={Boolean(error) || undefined} aria-describedby={describedBy} />
    {success && !error ? <Check size={15} className="yomni-input-status" aria-hidden="true" /> : rightIcon ? <span className="yomni-input-right">{rightIcon}</span> : null}
    {unit && <span className="yomni-input-unit" aria-hidden="true">{unit}</span>}
  </div>;
  return <div className={cx("yomni-field", className)}><label className={hideLabel ? "yomni-visually-hidden" : undefined} htmlFor={id}>{label}</label>{input}{hint && <small id={`${id}-hint`} className={errorText ? "yomni-visually-hidden" : undefined}>{hint}</small>}{errorText ? <small id={`${id}-error`} role="alert" className="yomni-field-error">{errorText}</small> : reserveErrorLine && <small className="yomni-field-reserved" aria-hidden="true">&nbsp;</small>}</div>;
});
function SuggestionText({ text, query }: { text: string; query: string }) {
  const index = query ? text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase()) : -1;
  if (index < 0) return <>{text}</>;
  return <>{text.slice(0, index)}<mark>{text.slice(index, index + query.length)}</mark>{text.slice(index + query.length)}</>;
}
function SuggestedInput({ suggestions = [], onChange, inputRef, onFocus, onBlur, onKeyDown,
  onSuggestionSelect, onSuggestionsOpenChange, onSuggestionQueryChange,
  filterSuggestions = true, inlineCompletion = false, ...props
}: InputProps & { inputRef: ForwardedRef<HTMLInputElement> }) {
  const { portal, externalPortal, locale } = useUi();
  const input = useRef<HTMLInputElement | null>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const pendingSelection = useRef<number | null>(null);
  const composing = useRef(false);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const id = useId();
  const options: InputSuggestion[] = suggestions.map((item) => typeof item === "object" ? item : { value: item });
  const visible = filterSuggestions ? options.filter((item) => `${item.value} ${item.label ?? ""} ${item.description ?? ""}`.toLocaleLowerCase().includes(query.toLocaleLowerCase())) : options;
  const selected = Math.min(active, Math.max(0, visible.length - 1));
  const show = (next: boolean) => { setOpen(next); onSuggestionsOpenChange?.(next); };
  const choose = (value: string | number) => { onChange?.(String(value)); onSuggestionSelect?.(String(value)); show(false); };
  useLayoutEffect(() => {
    if (pendingSelection.current === null) return;
    input.current?.setSelectionRange(pendingSelection.current, String(props.value ?? "").length);
    pendingSelection.current = null;
  }, [props.value, query]);
  useEffect(() => {
    if (open) portal?.querySelector(`[id="${id}-${selected}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open, selected, portal, id]);
  const popupOpen = open && (!externalPortal || !!portal);
  return <Popover.Root open={popupOpen} onOpenChange={show} modal={false}>
    <Popover.Anchor asChild><div className="yomni-input-suggestion-anchor" ref={anchor}>
      <Input {...props} suggestions={undefined} ref={(node) => {
        input.current = node;
        if (typeof inputRef === "function") inputRef(node); else if (inputRef) inputRef.current = node;
      }} role="combobox" aria-autocomplete={inlineCompletion ? "both" : "list"}
        aria-expanded={popupOpen} aria-controls={popupOpen ? id : undefined}
        aria-activedescendant={popupOpen && visible[selected] ? `${id}-${selected}` : undefined}
        autoComplete="off" onChange={(value) => {
          const previous = query;
          setQuery(value); setActive(0); show(true); onSuggestionQueryChange?.(value);
          const field = input.current;
          const completion = inlineCompletion && !composing.current && value.length > previous.length && field?.selectionStart === value.length
            ? options.map((item) => item.completion).find((candidate) => candidate?.toLocaleLowerCase().startsWith(value.toLocaleLowerCase()) && candidate.length > value.length)
            : undefined;
          if (completion) pendingSelection.current = value.length;
          onChange?.(completion ?? value);
        }} onCompositionStart={(event) => { composing.current = true; props.onCompositionStart?.(event); }}
        onCompositionEnd={(event) => { composing.current = false; props.onCompositionEnd?.(event); }} onFocus={(event) => {
          setQuery(""); setActive(-1); show(true); onSuggestionQueryChange?.(""); onFocus?.(event);
        }} onBlur={(event) => { show(false); onBlur?.(event); }} onKeyDown={(event) => {
          onKeyDown?.(event);
          if (event.defaultPrevented || isImeComposing(event.nativeEvent)) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault(); show(true);
            setActive((current) => (!open || current < 0) ? (event.key === "ArrowUp" ? Math.max(0, visible.length - 1) : 0) : (current + (event.key === "ArrowDown" ? 1 : -1) + visible.length) % (visible.length || 1));
          } else if (event.key === "Enter" && open && visible[selected]) {
            event.preventDefault(); choose(visible[selected].value);
          } else if (event.key === "Escape" && open) { event.preventDefault(); show(false); }
          else if (event.key === "Tab") show(false);
        }} />
    </div></Popover.Anchor>
    <Popover.Portal container={portal ?? undefined}>
      <Popover.Content className={cx("yomni-input-suggestion-content", options.some((item) => item.description || item.icon) && "yomni-input-suggestion-rich")} sideOffset={5} align="start" collisionPadding={8}
        style={{ width: "var(--radix-popover-trigger-width)", pointerEvents: "auto" }}
        onInteractOutside={(event) => { if (event.detail.originalEvent.composedPath().includes(anchor.current!)) event.preventDefault(); }}
        onOpenAutoFocus={(event) => event.preventDefault()} onCloseAutoFocus={(event) => event.preventDefault()}>
        <div id={id} role="listbox" aria-label={props.label}>
          {visible.length ? visible.map((option, index) => <div key={option.value} id={`${id}-${index}`} role="option"
            aria-selected={index === selected} data-active={index === selected}
            className="yomni-input-suggestion-option" onPointerMove={() => setActive(index)}
            onPointerDown={(event) => event.preventDefault()} onClick={() => choose(option.value)}>
            {option.icon && <span className="yomni-input-suggestion-icon" aria-hidden="true">{option.icon}</span>}
            <span className="yomni-input-suggestion-copy"><strong><SuggestionText text={option.description || option.icon ? option.label ?? String(option.value) : String(option.value)} query={query} /></strong>
              {option.description && <small><SuggestionText text={option.description} query={query} /></small>}
              {!option.description && option.label && <small><SuggestionText text={option.label} query={query} /></small>}
            </span>
          </div>) : <p className="yomni-choice-empty">{locale === "en" ? "No suggestions" : "没有匹配建议"}</p>}
        </div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> { label: string; hint?: string; hideLabel?: boolean; }
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea({ label, hint, hideLabel, className, id: given, ...props }, ref) {
  const auto = useId(), id = given ?? auto;
  const describedBy = cx(props["aria-describedby"], hint && `${id}-hint`) || undefined;
  return <div className={cx("yomni-field", className)}><label className={hideLabel ? "yomni-visually-hidden" : undefined} htmlFor={id}>{label}</label><textarea {...props} id={id} ref={ref} className="yomni-input yomni-textarea" aria-describedby={describedBy} />{hint && <small id={`${id}-hint`}>{hint}</small>}</div>;
});

export interface SelectOption { value: string; label: string; description?: string; icon?: ReactNode; disabled?: boolean; }
export interface SelectProps { label?: string; value?: string; defaultValue?: string; onValueChange?: (value: string) => void; options?: readonly SelectOption[]; children?: ReactNode; placeholder?: string; disabled?: boolean; open?: boolean; defaultOpen?: boolean; onOpenChange?: (open: boolean) => void; width?: "full" | "compact"; className?: string; }
function optionLabel(option: SelectOption) {
  return (
    <span className="yomni-select-item-label">
      {option.icon && <span className="yomni-select-item-icon" aria-hidden>{option.icon}</span>}
      <span className="yomni-select-item-text">{option.label}</span>
    </span>
  );
}
export function Select({ label, value, defaultValue, onValueChange, options, children, placeholder, disabled, open, defaultOpen, onOpenChange, width = "full", className }: SelectProps) {
  const { portal, locale } = useUi();
  // Radix normally mounts every closed list into a detached document fragment.
  // A controlled option list already knows its display value. Mount the collection
  // on focus for typeahead or with the first pointer open. Externally managed
  // open state keeps its normal mount and exit animation lifecycle.
  const [interacted, setInteracted] = useState(false);
  const direct = children == null && value !== undefined && !!options;
  const selected = direct ? options.find((item) => item.value === value) : undefined;
  const deferred = direct && !interacted && open === undefined && !defaultOpen;
  return (
    <RSelect.Root
      value={value}
      defaultValue={defaultValue}
      onValueChange={onValueChange}
      disabled={disabled}
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={!deferred ? onOpenChange : (next) => {
        if (next) setInteracted(true);
        onOpenChange?.(next);
      }}
    >
      {children ?? (
        <>
          <RSelect.Trigger
            className={cx("yomni-select-trigger", "yomni-control-select", width === "compact" && "yomni-select-trigger-compact", className)}
            aria-label={label}
            onFocus={deferred ? () => setInteracted(true) : undefined}
          >
            <RSelect.Value placeholder={placeholder ?? (locale === "en" ? "Select" : "请选择")}>
              {selected && optionLabel(selected)}
            </RSelect.Value>
            <RSelect.Icon><ChevronDown size={15} aria-hidden /></RSelect.Icon>
          </RSelect.Trigger>
          {!deferred && (
            <RSelect.Portal container={portal ?? undefined}>
              <RSelect.Content className="yomni-select-content" position="popper" sideOffset={5} collisionPadding={8}>
                <RSelect.Viewport>
                  {options?.map((option) => (
                    <RSelect.Item key={option.value} value={option.value} disabled={option.disabled} className="yomni-select-item">
                      <RSelect.ItemText>{optionLabel(option)}</RSelect.ItemText>
                      {option.description && <small>{option.description}</small>}
                      <RSelect.ItemIndicator><Check size={14} aria-hidden /></RSelect.ItemIndicator>
                    </RSelect.Item>
                  ))}
                </RSelect.Viewport>
              </RSelect.Content>
            </RSelect.Portal>
          )}
        </>
      )}
    </RSelect.Root>
  );
}
export function SelectTrigger({ children, className, ...props }: { children: ReactNode; className?: string; "aria-label"?: string }) { return <RSelect.Trigger {...props} className={cx("yomni-select-trigger", "yomni-control-select", className)}>{children}<RSelect.Icon><ChevronDown size={15} aria-hidden /></RSelect.Icon></RSelect.Trigger>; }
export function SelectValue({ placeholder, className }: { placeholder?: string; className?: string }) { return <RSelect.Value placeholder={placeholder} className={className} />; }
export function SelectContent({ children, className }: { children: ReactNode; className?: string }) { const { portal } = useUi(); return <RSelect.Portal container={portal ?? undefined}><RSelect.Content className={cx("yomni-select-content", className)} position="popper" sideOffset={5} collisionPadding={8}><RSelect.Viewport>{children}</RSelect.Viewport></RSelect.Content></RSelect.Portal>; }
export function SelectItem({ value, children, disabled, className }: { value: string; children: ReactNode; disabled?: boolean; className?: string }) { return <RSelect.Item value={value} disabled={disabled} className={cx("yomni-select-item", className)}><RSelect.ItemText>{children}</RSelect.ItemText><RSelect.ItemIndicator><Check size={14} aria-hidden /></RSelect.ItemIndicator></RSelect.Item>; }
export interface SwitchProps { label: string; checked: boolean; onCheckedChange: (checked: boolean) => void; disabled?: boolean; id?: string; showLabel?: boolean; }
export function Switch({ label, checked, onCheckedChange, disabled, id: givenId, showLabel = false }: SwitchProps) {
  const autoId = useId(), id = givenId ?? autoId;
  const control = (
    <RSwitch.Root
      id={id}
      aria-label={label}
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      className="yomni-switch yomni-control-switch"
    >
      <RSwitch.Thumb className="yomni-switch-thumb" />
    </RSwitch.Root>
  );
  return showLabel ? <span className="yomni-switch-with-label">{control}<label htmlFor={id}>{label}</label></span> : control;
}
export interface ToggleRowProps extends SwitchProps { description?: ReactNode; icon?: ReactNode; className?: string; }
export function ToggleRow({ label, description, icon, className, ...props }: ToggleRowProps) {
  const auto = useId(), id = props.id ?? auto;
  return <div className={cx("yomni-toggle-row", className)}><div>{icon ? <span className="yomni-toggle-row-label-with-icon"><span className="yomni-toggle-row-icon" aria-hidden>{icon}</span><label htmlFor={id}>{label}</label></span> : <label htmlFor={id}>{label}</label>}{description && <small>{description}</small>}</div><Switch {...props} id={id} label={label} /></div>;
}
