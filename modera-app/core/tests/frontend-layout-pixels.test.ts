import { afterEach, expect, it, vi } from "vitest";
import { frontendBounds } from "../apps/desktop/src/renderer/src/features/plugin-ui/frontend-layout";

afterEach(() => vi.unstubAllGlobals());
function bounds(parentBottom: number) {
  const parent = { parentElement: null, getBoundingClientRect: () => ({ top: 40, bottom: parentBottom, left: 50, right: 500 }) };
  const element = { parentElement: parent, getBoundingClientRect: () => ({ x: 50.666687, y: 98.666672, width: 300.666687, height: 792.666687, top: 98.666672, left: 50.666687, right: 351.333374, bottom: 891.333359 }), contains: () => false };
  vi.stubGlobal("innerWidth", 1400);
  vi.stubGlobal("innerHeight", 900);
  vi.stubGlobal("getComputedStyle", () => ({ overflowX: "hidden", overflowY: "hidden" }));
  vi.stubGlobal("document", { querySelectorAll: () => [], elementFromPoint: () => element });
  return frontendBounds(element as unknown as HTMLElement, { mode: "light", accent: "blue", colors: {} });
}
it("uses contained integer pixels despite fractional zoom rounding", () => {
  expect(bounds(891.333355)).toMatchObject({ x: 51, y: 99, width: 300, height: 792, visible: true });
});
it("still hides a genuinely clipped native surface", () => {
  expect(bounds(890)).toMatchObject({ visible: false });
});
