import { expect, test } from "vitest";
import { freeNativePosition, nativeLayoutSize } from "../src/native-layout";

test("automatic placements account for asymmetric widths and material or draft footprints", () => {
  const occupied = [{ x: 100, y: 100, ...nativeLayoutSize("material") }, { x: 520, y: 100, ...nativeLayoutSize("draft") }];
  expect(freeNativePosition({ x: 0, y: 120 }, nativeLayoutSize("draft"), occupied)).toEqual({ x: 0, y: 290 });
  expect(freeNativePosition({ x: 450, y: 120 }, nativeLayoutSize("turn"), occupied)).toEqual({ x: 450, y: 480 });
  expect(occupied[0]?.y).toBe(100);
});
test("all collision jumps move downward and stop after finite chained reservations", () => {
  const occupied = Array.from({ length: 100 }, (_, index) => ({ x: 80, y: 80 + index * 440, ...nativeLayoutSize("turn") }));
  expect(freeNativePosition({ x: 80, y: 80 }, nativeLayoutSize("turn"), occupied)).toEqual({ x: 80, y: 44080 });
  expect(freeNativePosition({ x: 480, y: 80 }, nativeLayoutSize("turn"), occupied)).toEqual({ x: 480, y: 80 });
});
test("attachment lanes reserve enough width and height without changing explicit coordinates", () => {
  expect(nativeLayoutSize("turn", 4)).toEqual({ width: 780, height: 760 });
  const position = { x: -400, y: -200 };
  expect(freeNativePosition(position, nativeLayoutSize("turn", 4), [{ x: 0, y: 0, ...nativeLayoutSize("turn") }])).toEqual({ x: -400, y: 440 });
  expect(position).toEqual({ x: -400, y: -200 });
});
