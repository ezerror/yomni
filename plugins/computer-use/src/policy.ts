import type { Configuration } from "./config";

export const OBSERVATIONS = ["list_apps", "list_windows", "get_window_state", "get_desktop_state", "verify_state", "get_screen_size", "get_cursor_position", "check_permissions", "health_report", "clipboard_read"] as const;
export const ACTIONS = ["click", "double_click", "right_click", "drag", "type_text", "press_key", "hotkey", "set_value", "scroll", "invoke_menu", "set_window_frame", "bring_to_front", "launch_app", "clipboard_write"] as const;
export interface Observation { key: string; at: number; snapshotId?: string; captureId?: string }
const inputActions = new Set(["click", "double_click", "right_click", "drag", "type_text", "press_key", "hotkey", "set_value", "scroll"]);
export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Arguments must be an object");
  return value as Record<string, unknown>;
}
export function targetKey(args: Record<string, unknown>): string {
  const target = args.target === undefined ? undefined : object(args.target);
  if (target) {
    for (const key of Object.keys(target)) if (!["kind", "pid", "window_id", "display_id"].includes(key)) throw new Error("UNKNOWN_TARGET_FIELD");
    if (args.pid !== undefined || args.window_id !== undefined || args.scope !== undefined) throw new Error("AMBIGUOUS_TARGET: use target or flat pid/window_id, not both.");
    if (target.kind === "desktop") {
      if (target.pid !== undefined || target.window_id !== undefined || target.display_id !== "primary") throw new Error("INVALID_DESKTOP_TARGET");
      return "desktop";
    }
    if (target.kind !== "window" || target.display_id !== undefined) throw new Error("INVALID_WINDOW_TARGET");
  } else if (args.scope === "desktop") {
    if (args.pid !== undefined || args.window_id !== undefined) throw new Error("AMBIGUOUS_TARGET");
    return "desktop";
  }
  const source = target ?? args;
  if (!Number.isSafeInteger(source.pid) || Number(source.pid) <= 0 || !Number.isSafeInteger(source.window_id) || Number(source.window_id) <= 0) throw new Error("EXACT_WINDOW_REQUIRED: provide both pid and window_id from list_windows.");
  return `window:${source.pid}:${source.window_id}`;
}

export function validateOperation(name: string, raw: unknown, mutate: boolean, config: Configuration, observations: Map<string, Observation>, now = Date.now()) {
  const args = { ...object(raw ?? {}) };
  const allowed: readonly string[] = mutate ? ACTIONS : OBSERVATIONS;
  if (!allowed.includes(name)) throw new Error("OPERATION_NOT_ALLOWED");
  if (JSON.stringify(args).length > 24000) throw new Error("ARGUMENTS_TOO_LARGE");
  // The model cannot choose another session, write screenshots to arbitrary files,
  // run scripts, use unobserved zoom frames, or request an unbounded capture.
  for (const key of ["session", "screenshot_out_file", "from_zoom", "display_only", "full_output", "capture_mode"]) if (key in args) throw new Error(`RESERVED_ARGUMENT: ${key}`);
  if (name.startsWith("clipboard_") && !config.allowClipboard) throw new Error("CLIPBOARD_DISABLED: enable clipboard access in Computer Use settings.");
  if (args.delivery_mode !== undefined && !["background", "foreground"].includes(String(args.delivery_mode))) throw new Error("INVALID_DELIVERY_MODE");
  if ((args.delivery_mode === "foreground" || name === "bring_to_front") && !config.allowForeground) throw new Error("FOREGROUND_DISABLED: enable foreground input in Computer Use settings.");
  if (name === "launch_app") {
    if (!config.allowForeground && args.start_minimized === false) throw new Error("FOREGROUND_DISABLED");
    args.start_minimized = config.allowForeground ? (args.start_minimized ?? true) : true;
    // Launch an app, never turn its command line into a second shell tool.
    for (const key of ["additional_arguments", "urls", "webkit_inspector_port", "launch_path"]) if (key in args) throw new Error(`LAUNCH_ARGUMENT_NOT_SUPPORTED: ${key}`);
    if (!["path", "name", "aumid", "bundle_id"].some((key) => typeof args[key] === "string" && String(args[key]).trim())) throw new Error("APP_IDENTITY_REQUIRED");
    return { args };
  }
  if (name.startsWith("clipboard_")) return { args };
  if (name === "get_desktop_state") {
    if (!config.allowDesktop) throw new Error("DESKTOP_DISABLED: enable full desktop access in Computer Use settings.");
    args.max_image_dimension = bounded(args.max_image_dimension, 1600, 320, 2560);
    return { args, key: "desktop" };
  }
  if (name === "get_window_state") {
    const key = targetKey(args);
    args.max_image_dimension = bounded(args.max_image_dimension, 1600, 320, 2560);
    args.max_elements = bounded(args.max_elements, 250, 1, 1000);
    args.max_depth = bounded(args.max_depth, 25, 1, 50);
    args.timeout_ms = bounded(args.timeout_ms, 1500, 100, Math.min(10000, config.timeoutMs));
    return { args, key };
  }
  if (!mutate) { if (name === "verify_state") targetKey(args); return { args }; }
  const key = targetKey(args);
  if (key === "desktop" && (!config.allowDesktop || !config.allowForeground)) throw new Error("DESKTOP_INPUT_DISABLED: full desktop and foreground input must both be enabled.");
  const observed = observations.get(key);
  if (!observed || now - observed.at > 60000) throw new Error("FRESH_OBSERVATION_REQUIRED: call get_window_state or get_desktop_state immediately before every action.");
  if (args.element_token !== undefined && (typeof args.element_token !== "string" || !observed.snapshotId || !args.element_token.startsWith(observed.snapshotId + ":"))) throw new Error("STALE_ELEMENT_TOKEN");
  if (args.capture_id !== undefined && args.capture_id !== observed.captureId) throw new Error("STALE_CAPTURE_ID");
  if (["x", "y", "from_x", "from_y", "to_x", "to_y"].some((k) => k in args) && !observed.captureId) throw new Error("SCREENSHOT_REQUIRED: observe with include_screenshot=true before a coordinate action.");
  if (name === "click" && args.x !== undefined) args.capture_id = observed.captureId;
  if (inputActions.has(name)) args.delivery_mode = key === "desktop" ? "foreground" : (args.delivery_mode ?? "background");
  if (name === "set_value" && !args.element_token) throw new Error("ELEMENT_TOKEN_REQUIRED");
  return { args, key };
}
function bounded(value: unknown, fallback: number, min: number, max: number) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || Number(value) < min || Number(value) > max) throw new Error(`VALUE_OUT_OF_RANGE: expected ${min}..${max}`);
  return Number(value);
}
