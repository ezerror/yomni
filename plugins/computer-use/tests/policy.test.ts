import { describe, it, expect } from "vitest";
import { configuration } from "../src/config";
import { validateOperation, type Observation } from "../src/policy";
const config = configuration();
const target = { pid: 42, window_id: 12 };
const observations = () => new Map<string, Observation>([["window:42:12", { key: "window:42:12", at: 1000, snapshotId: "s00000001", captureId: "capture-1" }]]);
const action = (name: string, args: Record<string, unknown>, values = config, seen = observations(), now = 1001) => validateOperation(name, args, true, values, seen, now);
describe("desktop action boundaries", () => {
  it("requires a fresh exact window even when the element carries identity", () => {
    expect(() => action("click", { element_token: "s00000001:3" })).toThrow("EXACT_WINDOW_REQUIRED");
    expect(() => action("click", { ...target, element_token: "s00000001:3" }, config, observations(), 61001)).toThrow("FRESH_OBSERVATION_REQUIRED");
    expect(() => action("click", { pid: 41, window_id: 12 })).toThrow("FRESH_OBSERVATION_REQUIRED");
    expect(action("click", { ...target, element_token: "s00000001:3" }).args.delivery_mode).toBe("background");
  });
  it("binds pixel input to the returned capture and rejects cross-snapshot tokens", () => {
    expect(action("click", { ...target, x: 100, y: 50 }).args.capture_id).toBe("capture-1");
    expect(() => action("click", { ...target, element_token: "s00000002:3" })).toThrow("STALE_ELEMENT_TOKEN");
    expect(() => action("click", { ...target, x: 1, y: 2, capture_id: "other" })).toThrow("STALE_CAPTURE_ID");
    const seen = observations(); seen.get("window:42:12")!.captureId = undefined;
    expect(() => action("drag", { ...target, from_x: 1 }, config, seen)).toThrow("SCREENSHOT_REQUIRED");
  });
  it("rejects ambiguous target forms and desktop escalation", () => {
    expect(() => action("click", { ...target, target: { kind: "window", ...target } })).toThrow("AMBIGUOUS_TARGET");
    expect(() => action("type_text", { ...target, text: "hello", delivery_mode: "foreground" })).toThrow("FOREGROUND_DISABLED");
    expect(() => action("click", { scope: "desktop", x: 0, y: 0 })).toThrow("DESKTOP_INPUT_DISABLED");
    expect(() => validateOperation("get_desktop_state", {}, false, config, new Map())).toThrow("DESKTOP_DISABLED");
    expect(() => action("clipboard_write", { text: "secret" })).toThrow("CLIPBOARD_DISABLED");
  });
  it("prevents alternate execution, file output, session selection and zoom bypasses", () => {
    for (const name of ["run_script", "run_steps", "kill_app", "install_extension", "browser_prepare"]) expect(() => action(name, {})).toThrow("OPERATION_NOT_ALLOWED");
    for (const field of ["session", "from_zoom", "screenshot_out_file", "display_only"]) expect(() => action("click", { ...target, [field]: "other" })).toThrow("RESERVED_ARGUMENT");
    expect(() => action("launch_app", { name: "cmd", additional_arguments: ["/c", "echo test"] })).toThrow("LAUNCH_ARGUMENT_NOT_SUPPORTED");
    expect(action("launch_app", { name: "calc" }).args.start_minimized).toBe(true);
  });
  it("bounds observation cost and does not silently accept unsupported modes", () => {
    expect(() => validateOperation("get_window_state", { ...target, max_elements: 100000 }, false, config, new Map())).toThrow("VALUE_OUT_OF_RANGE");
    expect(() => action("click", { ...target, delivery_mode: "auto" })).toThrow("INVALID_DELIVERY_MODE");
    expect(configuration({ timeoutSeconds: NaN }).timeoutMs).toBe(30000);
  });
});
