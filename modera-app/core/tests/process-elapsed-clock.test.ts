import { expect, it } from "vitest";
import { ProcessElapsedClock } from "../apps/desktop/src/renderer/src/features/chat/process-elapsed-clock";

it("keeps counting while a tool produces no metrics updates", () => {
  const clock = new ProcessElapsedClock();
  expect(clock.read(28000, true, 100)).toBe(28000);
  expect(clock.read(28000, true, 5100)).toBe(33000);
  expect(clock.read(28000, true, 32100)).toBe(60000);
});

it("resynchronizes with host metrics and freezes at the final duration", () => {
  const clock = new ProcessElapsedClock();
  clock.read(28000, true, 100);
  expect(clock.read(34000, true, 6100)).toBe(34000);
  expect(clock.read(34000, true, 8100)).toBe(36000);
  expect(clock.read(36500, false, 9100)).toBe(36500);
  expect(clock.read(36500, false, 19100)).toBe(36500);
});

it("starts a new run without retaining the previous elapsed time", () => {
  const clock = new ProcessElapsedClock();
  clock.read(60000, false, 100);
  expect(clock.read(0, true, 10000)).toBe(0);
  expect(clock.read(0, true, 12000)).toBe(2000);
});
