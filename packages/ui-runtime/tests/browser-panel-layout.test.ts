import { expect, it } from "vitest";
import {
  browserPanelAncestors,
  browserPanelClip,
  browserPanelLayout,
} from "../src/features/plugin-ui/browser-panel-layout";

it("rounds fractional panel edges inward at desktop zoom", () => {
  const result = browserPanelLayout(
    { x: 0, y: 60, width: 401, height: 720, visible: true },
    { x: 997.6, y: 119.6, width: 401.6, height: 780.6 },
  );
  expect(result.frame).toEqual({
    x: 998,
    y: 120,
    width: 401,
    height: 780,
    visible: true,
  });
  expect(result.bounds).toEqual({
    x: 998,
    y: 180,
    // The viewport ends at 1398.6 / 899.6 before rounding. Rounding the
    // panel origin first must not extend it to 1399 / 900.
    width: 400,
    height: 719,
    visible: true,
  });
});

it("clips a cached viewport to the current panel during a tab switch", () => {
  const result = browserPanelLayout(
    { x: 0, y: 60, width: 600, height: 800, visible: true },
    { x: 800, y: 100, width: 400, height: 700 },
  );
  expect(result.bounds).toEqual({
    x: 800,
    y: 160,
    width: 400,
    height: 640,
    visible: true,
  });
});

it("hides empty and explicitly hidden page regions", () => {
  const rect = { x: 10, y: 20, width: 100, height: 50 };
  expect(
    browserPanelLayout(
      { x: 0, y: 60, width: 100, height: 80, visible: true },
      rect,
    ).bounds.visible,
  ).toBe(false);
  expect(
    browserPanelLayout(
      { x: 0, y: 0, width: 100, height: 40, visible: false },
      rect,
    ).bounds.visible,
  ).toBe(false);
});

it("keeps an on-screen player when its message card extends below the window", () => {
  const result = browserPanelLayout(
    { x: 12, y: 123, width: 536, height: 301.5, visible: true },
    { x: 487, y: 309, width: 672, height: 607.5 },
    { x: 0, y: 0, width: 1280, height: 900 },
  );
  expect(result.frame).toEqual({
    x: 487,
    y: 309,
    width: 672,
    height: 591,
    visible: true,
  });
  expect(result.bounds).toEqual({
    x: 499,
    y: 432,
    width: 536,
    height: 301,
    visible: true,
  });
});

it("clips the native page above the composer at the message scrollport edge", () => {
  const result = browserPanelLayout(
    { x: 12, y: 123, width: 536, height: 301.5, visible: true },
    { x: 487, y: 309, width: 672, height: 607.5 },
    { x: 372, y: 95, width: 908, height: 600 },
  );
  expect(result.bounds).toEqual({
    x: 499,
    y: 432,
    width: 536,
    height: 263,
    visible: true,
  });
  expect(result.frame.y + result.frame.height).toBe(695);
});

it("preserves the original local origin while clipping above and left of the window", () => {
  const result = browserPanelLayout(
    { x: 20, y: 60, width: 200, height: 100, visible: true },
    { x: -30, y: -80, width: 300, height: 400 },
    { x: 0, y: 0, width: 800, height: 600 },
  );
  expect(result.bounds).toEqual({
    x: 0,
    y: 0,
    width: 190,
    height: 80,
    visible: true,
  });
});

it("hides a fully scrolled-out page and restores it from the same cached viewport", () => {
  const bounds = { x: 0, y: 20, width: 300, height: 200, visible: true };
  const clip = { x: 0, y: 50, width: 800, height: 500 };
  expect(
    browserPanelLayout(
      bounds,
      { x: 100, y: -300, width: 300, height: 250 },
      clip,
    ).bounds.visible,
  ).toBe(false);
  expect(
    browserPanelLayout(
      bounds,
      { x: 100, y: 100, width: 300, height: 250 },
      clip,
    ).bounds,
  ).toEqual({ x: 100, y: 120, width: 300, height: 200, visible: true });
});

it("rounds fractional absolute intersections inward after zoom or a smaller tab switch", () => {
  const result = browserPanelLayout(
    { x: 0.4, y: 20.4, width: 600, height: 800, visible: true },
    { x: 997.6, y: 119.6, width: 401.6, height: 780.6 },
    { x: 1000.2, y: 130.2, width: 350.6, height: 400.6 },
  );
  expect(result.frame).toEqual({
    x: 1001,
    y: 131,
    width: 349,
    height: 399,
    visible: true,
  });
  expect(result.bounds).toEqual({
    x: 1001,
    y: 140,
    width: 349,
    height: 390,
    visible: true,
  });
});

function element(
  rect: { x: number; y: number; width: number; height: number },
  parent: Element | null,
  style = { overflowX: "visible", overflowY: "visible" },
) {
  return {
    parentElement: parent,
    getRootNode: () => ({}),
    getBoundingClientRect: () => rect,
    offsetWidth: rect.width,
    offsetHeight: rect.height,
    clientWidth: rect.width,
    clientHeight: rect.height,
    clientLeft: 0,
    clientTop: 0,
    style,
  };
}

it("follows ShadowRoot ancestors and clips each scrolling axis separately", () => {
  const horizontal = element({ x: 50, y: 0, width: 500, height: 900 }, null, {
    overflowX: "hidden",
    overflowY: "visible",
  });
  const vertical = element(
    { x: 0, y: 95, width: 1280, height: 600 },
    horizontal as unknown as Element,
    { overflowX: "visible", overflowY: "auto" },
  );
  const panel = {
    parentElement: null,
    getRootNode: () => ({ host: vertical }),
    ownerDocument: {
      defaultView: {
        innerWidth: 1280,
        innerHeight: 900,
        getComputedStyle: (node: typeof vertical) => node.style,
      },
    },
  } as unknown as HTMLElement;
  expect(browserPanelAncestors(panel)).toEqual([vertical, horizontal]);
  expect(browserPanelClip(panel)).toEqual({
    x: 50,
    y: 95,
    width: 500,
    height: 600,
  });
});

it("excludes scaled scrollport borders and scrollbars from the visible region", () => {
  const scrollport = {
    ...element({ x: 100, y: 100, width: 800, height: 600 }, null),
    offsetWidth: 400,
    offsetHeight: 300,
    clientLeft: 2,
    clientTop: 3,
    clientWidth: 390,
    clientHeight: 290,
  };
  const panel = {
    parentElement: scrollport,
    ownerDocument: {
      defaultView: {
        innerWidth: 1400,
        innerHeight: 900,
        getComputedStyle: () => ({ overflowX: "scroll", overflowY: "clip" }),
      },
    },
  } as unknown as HTMLElement;
  expect(browserPanelClip(panel)).toEqual({
    x: 104,
    y: 106,
    width: 780,
    height: 580,
  });
});
