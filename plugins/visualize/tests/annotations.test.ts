import { describe, expect, it } from "vitest";
import {
  annotationGlobals,
  annotationPrompt,
  changeAnnotationValue,
  emptyAnnotationState,
  reduceAnnotationRequest,
} from "../src/annotations";

const range = {
  callback: "tweak-1-1",
  type: "range",
  label: "Radius",
  reference: "--radius",
  currentValue: 18,
  min: 0,
  max: 40,
  step: 1,
};
function registration(type = "register", controls = [range], visible = true) {
  return {
    type,
    registrationId: "tweak-1",
    annotationControls: { controlsMode: "replace", controls },
    targets: [
      {
        id: "1",
        label: "Music player",
        selector: "#player",
        tagName: "div",
        visible,
        rect: { x: 0, y: 0, width: 100, height: 100 },
      },
    ],
  };
}
describe("Codex Tweak host protocol", () => {
  it("acknowledges controls and returns reversible original-value changes", () => {
    const opened = reduceAnnotationRequest(
      emptyAnnotationState(),
      registration(),
    );
    expect(opened.result).toEqual({
      annotationControls: { controls: [range] },
    });
    expect(opened.state.active).toBe(false);
    const changed = changeAnnotationValue(
      opened.state,
      "tweak-1",
      range.callback,
      25,
    );
    expect(annotationGlobals(changed)).toEqual({
      active: false,
      changes: [
        {
          registrationId: "tweak-1",
          targetId: "1",
          annotationControlChanges: [
            { callback: range.callback, previousValue: 18, value: 25 },
          ],
        },
      ],
    });
    expect(annotationGlobals(changed, true).changes).toEqual([]);
    expect(changed.changes).toHaveLength(1);
    expect(
      changeAnnotationValue(changed, "tweak-1", range.callback, 18).changes,
    ).toEqual([]);
    expect(annotationPrompt(changed)).toContain('"selector": "#player"');
    expect(annotationPrompt(changed)).toContain('"reference": "--radius"');
    expect(annotationPrompt(changed)).not.toContain("tweak-1");
  });
  it("preserves edits across variant hiding, clears selection, and disposes bindings", () => {
    let state = reduceAnnotationRequest(
      emptyAnnotationState(),
      registration(),
    ).state;
    state = { ...state, active: true };
    state = reduceAnnotationRequest(state, {
      type: "select",
      registrationId: "tweak-1",
      targetId: "1",
    }).state;
    state = changeAnnotationValue(state, "tweak-1", range.callback, 25);
    state = reduceAnnotationRequest(
      state,
      registration("update", [range], false),
    ).state;
    expect(state.selection).toBeUndefined();
    expect(state.registrations["tweak-1"].target.visible).toBe(false);
    expect(state.changes).toHaveLength(1);
    expect(() =>
      reduceAnnotationRequest(state, {
        type: "select",
        registrationId: "tweak-1",
        targetId: "1",
      }),
    ).toThrow();
    state = reduceAnnotationRequest(state, { type: "escape" }).state;
    expect(state.active).toBe(false);
    state = reduceAnnotationRequest(state, {
      type: "dispose",
      registrationId: "tweak-1",
    }).state;
    expect(Object.keys(state.registrations)).toHaveLength(0);
    expect(state.changes).toEqual([]);
  });
  it("drops stale edits when a binding is replaced with a new baseline", () => {
    let state = reduceAnnotationRequest(
      emptyAnnotationState(),
      registration(),
    ).state;
    state = changeAnnotationValue(state, "tweak-1", range.callback, 25);
    state = reduceAnnotationRequest(
      state,
      registration("update", [{ ...range, currentValue: 10 }]),
    ).state;
    expect(state.changes).toEqual([]);
    expect(() =>
      reduceAnnotationRequest(state, {
        ...registration("update"),
        targets: [{ ...registration().targets[0], id: "2" }],
      }),
    ).toThrow();
  });
  it("validates all control types and rejects forged callbacks and values", () => {
    const controls = [
      range,
      {
        callback: "tweak-1-2",
        type: "color",
        label: "Accent",
        currentValue: "#7c3aed",
      },
      {
        callback: "tweak-1-3",
        type: "toggle",
        label: "Playing",
        currentValue: true,
      },
      {
        callback: "tweak-1-4",
        type: "select",
        label: "Layout",
        currentValue: "compact",
        options: [
          { label: "Compact", value: "compact" },
          { label: "Wide", value: "wide" },
        ],
      },
    ];
    const state = reduceAnnotationRequest(
      emptyAnnotationState(),
      registration("register", controls as (typeof range)[]),
    ).state;
    expect(
      changeAnnotationValue(state, "tweak-1", "tweak-1-2", "#abcd").changes,
    ).toHaveLength(1);
    expect(
      changeAnnotationValue(state, "tweak-1", "tweak-1-3", false).changes,
    ).toHaveLength(1);
    expect(
      changeAnnotationValue(state, "tweak-1", "tweak-1-4", "wide").changes,
    ).toHaveLength(1);
    for (const [callback, value] of [
      [range.callback, 41],
      [range.callback, NaN],
      ["tweak-1-2", "red"],
      ["tweak-1-3", "false"],
      ["tweak-1-4", "invented"],
      ["missing", 18],
    ])
      expect(() =>
        changeAnnotationValue(state, "tweak-1", callback as string, value),
      ).toThrow();
  });
  it("bounds registration metadata and prevents prototype keys and unbounded payloads", () => {
    const empty = emptyAnnotationState();
    for (const input of [
      { ...registration(), registrationId: "__proto__" },
      registration(
        "register",
        Array.from({ length: 13 }, () => range),
      ),
      registration("register", [range, range]),
      registration("register", [{ ...range, step: 0 }]),
      registration("register", [{ ...range, reference: "contains spaces" }]),
      {
        ...registration(),
        targets: [
          {
            ...registration().targets[0],
            rect: { x: 0, y: 0, width: -1, height: 10 },
          },
        ],
      },
      { ...registration(), targets: Array(2).fill(registration().targets[0]) },
    ])
      expect(() => reduceAnnotationRequest(empty, input)).toThrow();
    expect(() => annotationPrompt(empty)).toThrow(
      "Change a design control first",
    );
  });
});
