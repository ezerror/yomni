import { expect, it } from "vitest";
import { loadUiComponents } from "@yomni/ui/component-loaders";
import { Button } from "@yomni/ui/primitives";
import { UiProvider, useUi } from "@yomni/ui/provider";

it("loads only requested public exports and shares the existing component and theme identities", async () => {
  const loaded = await loadUiComponents([
    "Button",
    "UiProvider",
    "useUi",
    "Button",
  ]);
  expect(Object.keys(loaded).sort()).toEqual(
    ["Button", "UiProvider", "useUi"].sort(),
  );
  expect(loaded.Button).toBe(Button);
  expect(loaded.UiProvider).toBe(UiProvider);
  expect(loaded.useUi).toBe(useUi);
  expect((await loadUiComponents(["Button"])).Button).toBe(Button);
});

it("does not admit unexported internals or prototype properties", async () => {
  await expect(loadUiComponents(["fileIconAssets"])).rejects.toThrow(
    "Unknown public UI export",
  );
  await expect(loadUiComponents(["__proto__"])).rejects.toThrow(
    "Unknown public UI export",
  );
  await expect(loadUiComponents(["constructor"])).rejects.toThrow(
    "Unknown public UI export",
  );
});
