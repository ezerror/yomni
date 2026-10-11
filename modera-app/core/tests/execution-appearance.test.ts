import { expect, it } from "vitest";
import {
  appearancePresets,
  resolveAppearance,
  parseAppearance,
  serializeAppearance,
} from "@modera/ui";

it("all presets and old imported execution names use the single standard presentation", () => {
  for (const preset of Object.values(appearancePresets))
    expect(preset.execution).toBe("standard");
  for (const execution of ["cards", "timeline", "compact", "standard", "other"])
    expect(resolveAppearance({ execution }).execution).toBe("standard");
});
it("execution expands inline by default and supports persisted bounded scrolling", () => {
  expect(resolveAppearance().executionOverflow).toBe("expanded");
  expect(
    resolveAppearance({ executionOverflow: "invalid" }).executionOverflow,
  ).toBe("expanded");
  expect(
    parseAppearance(
      serializeAppearance(resolveAppearance({ executionOverflow: "scroll" })),
    ).executionOverflow,
  ).toBe("scroll");
});
