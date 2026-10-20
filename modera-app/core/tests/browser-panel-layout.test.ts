import { expect, it } from "vitest";
import { browserPanelLayout } from "../apps/desktop/src/renderer/src/features/plugin-ui/browser-panel-layout";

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
    width: 401,
    height: 720,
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
