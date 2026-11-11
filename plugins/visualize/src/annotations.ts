/** Yomni's host implementation of the bundled Tweak registration protocol. */
export type AnnotationValue = string | number | boolean;
type BaseControl = {
  callback: string;
  label: string;
  reference?: string;
  currentValue: AnnotationValue;
};
export type AnnotationControl = BaseControl &
  (
    | { type: "range"; min: number; max: number; step: number }
    | { type: "color" }
    | { type: "toggle" }
    | { type: "select"; options: { label: string; value: string }[] }
  );
export type AnnotationTarget = {
  id: string;
  label: string;
  selector: string;
  tagName: string;
  visible: boolean;
  rect: { x: number; y: number; width: number; height: number };
};
export type AnnotationRegistration = {
  registrationId: string;
  target: AnnotationTarget;
  controls: AnnotationControl[];
};
export type AnnotationChange = {
  registrationId: string;
  targetId: string;
  annotationControlChanges: {
    callback: string;
    previousValue: AnnotationValue;
    value: AnnotationValue;
  }[];
};
export type AnnotationState = {
  registrations: Record<string, AnnotationRegistration>;
  active: boolean;
  selection?: { registrationId: string; targetId: string };
  changes: AnnotationChange[];
};

export const emptyAnnotationState = (): AnnotationState => ({
  registrations: {},
  active: false,
  changes: [],
});
const fail = (): never => {
  throw new TypeError("Invalid visualization design controls");
};
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return fail();
  return value as Record<string, unknown>;
}
function text(value: unknown, maximum: number): string {
  if (
    typeof value !== "string" ||
    !value.length ||
    value.length > maximum ||
    /[\u0000-\u001f\u007f]/.test(value)
  )
    return fail();
  return value;
}
function identifier(value: unknown): string {
  const result = text(value, 128);
  if (
    !/^[A-Za-z0-9_-]+$/.test(result) ||
    ["__proto__", "constructor", "prototype"].includes(result)
  )
    return fail();
  return result;
}
function number(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fail();
  return value;
}
export function isAnnotationValue(
  control: AnnotationControl,
  value: unknown,
): value is AnnotationValue {
  switch (control.type) {
    case "range":
      return (
        typeof value === "number" &&
        Number.isFinite(value) &&
        value >= control.min &&
        value <= control.max
      );
    case "color":
      return (
        typeof value === "string" &&
        /^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.test(value)
      );
    case "toggle":
      return typeof value === "boolean";
    case "select":
      return (
        typeof value === "string" &&
        control.options.some((option) => option.value === value)
      );
  }
}
function controls(input: unknown): AnnotationControl[] {
  const payload = record(input);
  if (
    JSON.stringify(payload).length > 16384 ||
    payload.controlsMode !== "replace" ||
    !Array.isArray(payload.controls) ||
    payload.controls.length > 12
  )
    return fail();
  const callbacks = new Set<string>();
  return payload.controls.map((raw) => {
    const value = record(raw),
      callback = identifier(value.callback);
    if (callbacks.has(callback)) return fail();
    callbacks.add(callback);
    const base: BaseControl = {
      callback,
      label: text(value.label, 160),
      currentValue: value.currentValue as AnnotationValue,
    };
    if (value.reference !== undefined) {
      base.reference = text(value.reference, 256);
      if (!/^[\w.\/:@$#-]+$/.test(base.reference)) return fail();
    }
    let result: AnnotationControl;
    if (value.type === "range") {
      const min = number(value.min),
        max = number(value.max),
        step = number(value.step);
      if (min > max || step <= 0) return fail();
      result = { ...base, type: "range", min, max, step };
    } else if (value.type === "color" || value.type === "toggle")
      result = { ...base, type: value.type };
    else if (value.type === "select") {
      if (
        !Array.isArray(value.options) ||
        !value.options.length ||
        value.options.length > 12
      )
        return fail();
      const options = value.options.map((rawOption) => {
        const option = record(rawOption);
        return {
          label: text(option.label, 160),
          value: text(option.value, 256),
        };
      });
      if (
        new Set(options.map((option) => option.value)).size !== options.length
      )
        return fail();
      result = { ...base, type: "select", options };
    } else return fail();
    if (!isAnnotationValue(result, result.currentValue)) return fail();
    return result;
  });
}
function target(input: unknown): AnnotationTarget {
  if (!Array.isArray(input) || input.length !== 1) return fail();
  const value = record(input[0]),
    bounds = record(value.rect);
  if (typeof value.visible !== "boolean") return fail();
  const rect = {
    x: number(bounds.x),
    y: number(bounds.y),
    width: number(bounds.width),
    height: number(bounds.height),
  };
  if (rect.width < 0 || rect.height < 0) return fail();
  const tagName = text(value.tagName, 80);
  if (!/^[a-z][a-z0-9-]*$/.test(tagName)) return fail();
  return {
    id: identifier(value.id),
    label: text(value.label, 80),
    selector: text(value.selector, 1024),
    tagName,
    visible: value.visible,
    rect,
  };
}

/** All frame input is untrusted; only this narrow local protocol is accepted. */
export function reduceAnnotationRequest(
  state: AnnotationState,
  input: unknown,
): { state: AnnotationState; result: unknown } {
  const value = record(input);
  if (value.type === "escape")
    return { state: { ...state, active: false }, result: null };
  const id = identifier(value.registrationId),
    existing = state.registrations[id];
  if (value.type === "dispose") {
    const registrations = { ...state.registrations };
    delete registrations[id];
    return {
      state: {
        ...state,
        registrations,
        changes: state.changes.filter((change) => change.registrationId !== id),
        ...(state.selection?.registrationId === id
          ? { selection: undefined }
          : {}),
      },
      result: null,
    };
  }
  if (value.type === "select") {
    if (
      !existing ||
      existing.target.id !== identifier(value.targetId) ||
      !existing.target.visible
    )
      return fail();
    return {
      state: {
        ...state,
        selection: { registrationId: id, targetId: existing.target.id },
      },
      result: null,
    };
  }
  if (value.type !== "register" && value.type !== "update") return fail();
  if (
    (value.type === "register" && existing) ||
    (value.type === "update" && !existing)
  )
    return fail();
  if (!existing && Object.keys(state.registrations).length >= 64) return fail();
  const nextTarget = target(value.targets),
    nextControls = controls(value.annotationControls);
  if (existing && existing.target.id !== nextTarget.id) return fail();
  const registration: AnnotationRegistration = {
    registrationId: id,
    target: nextTarget,
    controls: nextControls,
  };
  const changes = state.changes.flatMap((change) => {
    if (change.registrationId !== id) return [change];
    const edits = change.annotationControlChanges.filter((edit) =>
      nextControls.some(
        (control) =>
          control.callback === edit.callback &&
          control.currentValue === edit.previousValue &&
          isAnnotationValue(control, edit.value),
      ),
    );
    return edits.length ? [{ ...change, annotationControlChanges: edits }] : [];
  });
  return {
    state: {
      ...state,
      registrations: { ...state.registrations, [id]: registration },
      changes,
      ...(state.selection?.registrationId === id && !nextTarget.visible
        ? { selection: undefined }
        : {}),
    },
    result: { annotationControls: { controls: nextControls } },
  };
}

export function changeAnnotationValue(
  state: AnnotationState,
  registrationId: string,
  callback: string,
  value: unknown,
): AnnotationState {
  const registration = state.registrations[registrationId],
    control = registration?.controls.find((item) => item.callback === callback);
  if (!registration || !control || !isAnnotationValue(control, value))
    return fail();
  const previous = state.changes.find(
    (change) => change.registrationId === registrationId,
  );
  const edits = (previous?.annotationControlChanges ?? []).filter(
    (edit) => edit.callback !== callback,
  );
  if (value !== control.currentValue)
    edits.push({ callback, previousValue: control.currentValue, value });
  const changes = state.changes.filter(
    (change) => change.registrationId !== registrationId,
  );
  if (edits.length)
    changes.push({
      registrationId,
      targetId: registration.target.id,
      annotationControlChanges: edits,
    });
  return { ...state, changes };
}
export function annotationGlobals(
  state: AnnotationState,
  previewOriginal = false,
) {
  return {
    active: state.active,
    ...(state.selection ? { selection: state.selection } : {}),
    changes: previewOriginal ? [] : state.changes,
  };
}
export function annotationPrompt(state: AnnotationState, zh = false): string {
  const changes = state.changes.flatMap((change) => {
    const registration = state.registrations[change.registrationId];
    if (!registration) return [];
    return [
      {
        target: {
          label: registration.target.label,
          selector: registration.target.selector,
        },
        changes: change.annotationControlChanges.map((edit) => {
          const control = registration.controls.find(
            (item) => item.callback === edit.callback,
          )!;
          return {
            label: control.label,
            ...(control.reference ? { reference: control.reference } : {}),
            from: edit.previousValue,
            to: edit.value,
          };
        }),
      },
    ];
  });
  if (!changes.length)
    throw new Error(zh ? "请先调整设计参数" : "Change a design control first");
  const prompt =
    (zh
      ? "请将以下设计调整应用到当前可视化，并保留其他行为：\n"
      : "Apply these design changes to the current visualization while preserving its other behavior:\n") +
    JSON.stringify(changes, null, 2);
  if (prompt.length > 12000)
    throw new Error(
      zh
        ? "调整内容过多，请分批提交"
        : "Too many changes; submit a smaller group",
    );
  return prompt;
}
