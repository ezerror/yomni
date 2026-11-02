import { expect, test } from "vitest";
import { composerSlot } from "../src/frontend/features/plugin-ui/composer-slot";
test("native input slots cannot cover host chrome or carry styles", () => {
  const slot = {
    draftId: "22222222-2222-4222-8222-222222222222",
    revision: 0,
    x: 10,
    y: 20,
    width: 460,
    height: 290,
  };
  expect(composerSlot(slot, 800, 600)).toEqual(slot);
  for (const invalid of [
    { ...slot, x: -1 },
    { ...slot, x: 500 },
    { ...slot, width: 1000 },
    { ...slot, height: Infinity },
    { ...slot, revision: -1 },
    { ...slot, style: "position:fixed" },
  ])
    expect(composerSlot(invalid, 800, 600)).toBeNull();
});
test("scaled native slots validate logical input bounds and physical frame containment", () => {
  const base = {
    draftId: "22222222-2222-4222-8222-222222222222",
    revision: 0,
    x: 10,
    y: 20,
  };
  for (const scale of [0.2, 0.5, 1, 2]) {
    const slot = { ...base, width: 456 * scale, height: 290 * scale, scale };
    expect(composerSlot(slot, 1000, 700)).toEqual(slot);
  }
  for (const scale of [null, "1", 0, 0.1, 2.01, Infinity, NaN])
    expect(
      composerSlot({ ...base, width: 456, height: 290, scale }, 1000, 700),
    ).toBeNull();
  expect(
    composerSlot({ ...base, width: 100, height: 100, scale: 1 }, 1000, 700),
  ).toBeNull();
  expect(
    composerSlot(
      { ...base, width: 912, height: 580, scale: 2, x: 100 },
      1000,
      700,
    ),
  ).toBeNull();
});
