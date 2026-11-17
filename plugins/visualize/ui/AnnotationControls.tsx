import React, { useState } from "react";
import {
  annotationPrompt,
  changeAnnotationValue,
  type AnnotationControl,
  type AnnotationState,
  type AnnotationValue,
} from "../src/annotations";

export type AnnotationControlsProps = {
  state: AnnotationState;
  locale: string;
  onStateChange(state: AnnotationState): void;
  onPreviewOriginal(preview: boolean): void;
  onSubmit?(prompt: string): Promise<void>;
  onError?(error: string): void;
};
const css = `.visualization-design{margin:8px 0;padding:12px;background:var(--yomni-soft);border-radius:8px;font-size:13px}.visualization-design header,.visualization-design footer{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.visualization-design header strong{flex:1}.visualization-design fieldset{min-width:0;border:0;border-top:1px solid var(--yomni-line);padding:10px 0;margin:10px 0}.visualization-design legend{padding:0 4px}.visualization-design label{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:10px 0}.visualization-design label>span{flex:1;min-width:90px}.visualization-design input,.visualization-design select{font:inherit;color:var(--yomni-ink);background:var(--yomni-control);max-width:100%;min-height:32px}.visualization-design input[type=range]{flex:1;min-width:100px}.visualization-design input[type=text]{width:100px}.visualization-design button[aria-pressed=true]{outline:2px solid var(--yomni-accent)}.visualization-design output{font-variant-numeric:tabular-nums}.visualization-design p{margin:8px 0}`;
function colorInput(value: string) {
  if (value.length === 4 || value.length === 5)
    return "#" + [...value.slice(1, 4)].map((part) => part + part).join("");
  return value.slice(0, 7);
}
function Field({
  control,
  value,
  onChange,
}: {
  control: AnnotationControl;
  value: AnnotationValue;
  onChange(value: AnnotationValue): void;
}) {
  const id = React.useId();
  return (
    <label htmlFor={id}>
      <span>{control.label}</span>
      {control.type === "range" ? (
        <>
          <input
            id={id}
            type="range"
            min={control.min}
            max={control.max}
            step={control.step}
            value={value as number}
            onChange={(event) => onChange(event.currentTarget.valueAsNumber)}
          />
          <output htmlFor={id}>{value}</output>
        </>
      ) : control.type === "toggle" ? (
        <input
          id={id}
          type="checkbox"
          checked={value as boolean}
          onChange={(event) => onChange(event.currentTarget.checked)}
        />
      ) : control.type === "select" ? (
        <select
          id={id}
          value={value as string}
          onChange={(event) => onChange(event.currentTarget.value)}
        >
          {control.options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : (
        <>
          <input
            type="color"
            aria-label={control.label + " color"}
            value={colorInput(value as string)}
            onChange={(event) => onChange(event.currentTarget.value)}
          />
          <input
            id={id}
            type="text"
            aria-label={control.label + " hex"}
            value={value as string}
            onChange={(event) => {
              if (
                /^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.test(
                  event.currentTarget.value,
                )
              )
                onChange(event.currentTarget.value);
            }}
          />
        </>
      )}
    </label>
  );
}
export function AnnotationControls({
  state,
  locale,
  onStateChange,
  onPreviewOriginal,
  onSubmit,
  onError,
}: AnnotationControlsProps) {
  const [previewing, setPreviewing] = useState(false),
    [sending, setSending] = useState(false);
  const zh = locale.startsWith("zh"),
    registrations = Object.values(state.registrations).filter(
      (item) => item.target.visible,
    );
  const preview = (value: boolean) => {
    setPreviewing(value);
    onPreviewOriginal(value);
  };
  if (!Object.keys(state.registrations).length) return null;
  return (
    <section
      className="visualization-design"
      aria-label={zh ? "设计调整" : "Design controls"}
    >
      <style>{css}</style>
      <header>
        <strong>{zh ? "设计调整" : "Design controls"}</strong>
        <button
          type="button"
          aria-expanded={state.active}
          onClick={() => {
            preview(false);
            onStateChange({ ...state, active: !state.active });
          }}
        >
          {state.active
            ? zh
              ? "关闭"
              : "Close"
            : zh
              ? "调整设计"
              : "Adjust design"}
        </button>
      </header>
      {state.active && (
        <>
          {!registrations.length && (
            <p>
              {zh
                ? "当前设计没有可调整的控件"
                : "No controls in the current variant"}
            </p>
          )}
          {registrations.map((registration) => (
            <fieldset
              key={registration.registrationId}
              data-design-target={registration.target.id}
            >
              <legend>{registration.target.label}</legend>
              {registration.controls.map((control) => {
                const changed = state.changes
                  .find(
                    (change) =>
                      change.registrationId === registration.registrationId,
                  )
                  ?.annotationControlChanges.find(
                    (change) => change.callback === control.callback,
                  );
                return (
                  <Field
                    key={control.callback}
                    control={control}
                    value={changed?.value ?? control.currentValue}
                    onChange={(value) => {
                      preview(false);
                      onStateChange(
                        changeAnnotationValue(
                          state,
                          registration.registrationId,
                          control.callback,
                          value,
                        ),
                      );
                    }}
                  />
                );
              })}
            </fieldset>
          ))}
          <footer>
            <button
              type="button"
              disabled={!state.changes.length || sending}
              onClick={() => {
                preview(false);
                onStateChange({ ...state, changes: [] });
              }}
            >
              {zh ? "重置" : "Reset"}
            </button>
            <button
              type="button"
              aria-pressed={previewing}
              disabled={!state.changes.length || sending}
              onPointerDown={(event) => {
                event.currentTarget.setPointerCapture(event.pointerId);
                preview(true);
              }}
              onPointerUp={() => preview(false)}
              onPointerCancel={() => preview(false)}
              onBlur={() => preview(false)}
              onKeyDown={(event) => {
                if (event.key === " " || event.key === "Enter") {
                  event.preventDefault();
                  preview(true);
                }
              }}
              onKeyUp={(event) => {
                if (event.key === " " || event.key === "Enter") {
                  event.preventDefault();
                  preview(false);
                }
              }}
            >
              {zh ? "按住查看原始设计" : "Hold to view original"}
            </button>
            {onSubmit && (
              <button
                type="button"
                disabled={!state.changes.length || sending}
                onClick={() => {
                  try {
                    const prompt = annotationPrompt(state, zh);
                    preview(false);
                    setSending(true);
                    void onSubmit(prompt)
                      .catch((error) => onError?.(String(error)))
                      .finally(() => setSending(false));
                  } catch (error) {
                    onError?.(String(error));
                  }
                }}
              >
                {sending
                  ? zh
                    ? "正在发送…"
                    : "Sending…"
                  : zh
                    ? "提交设计调整"
                    : "Submit design changes"}
              </button>
            )}
          </footer>
        </>
      )}
    </section>
  );
}
