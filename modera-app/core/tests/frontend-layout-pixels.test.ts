import { afterEach, expect, it, vi } from "vitest";
import { frontendBounds } from "../apps/desktop/src/renderer/src/features/plugin-ui/frontend-layout";

afterEach(() => vi.unstubAllGlobals());
function bounds(
  parentBottom: number,
  resizing = false,
  overlay = false,
  owned = false,
  dialog = false,
  modal = false,
) {
  const parent = {
    parentElement: null,
    getBoundingClientRect: () => ({
      top: 40,
      bottom: parentBottom,
      left: 50,
      right: 500,
    }),
  };
  const element = {
    parentElement: parent,
    closest: () => (resizing ? parent : null),
    getBoundingClientRect: () => ({
      x: 50.666687,
      y: 98.666672,
      width: 300.666687,
      height: 792.666687,
      top: 98.666672,
      left: 50.666687,
      right: 351.333374,
      bottom: 891.333359,
    }),
    contains: () => false,
  };
  vi.stubGlobal("innerWidth", 1400);
  vi.stubGlobal("innerHeight", 900);
  vi.stubGlobal("getComputedStyle", () => ({
    overflowX: "hidden",
    overflowY: "hidden",
  }));
  const input = {};
  const ownedOverlay = { contains: (node: unknown) => node === input };
  vi.stubGlobal("document", {
    querySelectorAll: () =>
      dialog || modal
        ? [
            {
              matches: () => modal,
              contains: () => false,
              getBoundingClientRect: () => ({
                width: 100,
                height: 100,
                left: modal ? 1000 : 100,
                right: modal ? 1100 : 200,
                top: 200,
                bottom: 300,
              }),
            },
          ]
        : [],
    elementFromPoint: () => (overlay ? input : element),
  });
  return frontendBounds(
    element as unknown as HTMLElement,
    { mode: "light", accent: "blue", colors: {} },
    owned ? (ownedOverlay as unknown as HTMLElement) : undefined,
  );
}
it("uses contained integer pixels despite fractional zoom rounding", () => {
  expect(bounds(891.333355)).toMatchObject({
    x: 51,
    y: 99,
    width: 300,
    height: 792,
    visible: true,
  });
});
it("still hides a genuinely clipped native surface", () => {
  expect(bounds(890)).toMatchObject({ visible: false });
});
it("temporarily hides native views while the host owns a panel drag", () => {
  expect(bounds(891.333355, true)).toMatchObject({ visible: false });
  expect(bounds(891.333355, false)).toMatchObject({ visible: true });
});
it("permits only a host-owned input overlay while preserving dialog and clipping guards", () => {
  expect(bounds(891.333355, false, true)).toMatchObject({ visible: false });
  expect(bounds(891.333355, false, true, true)).toMatchObject({
    visible: true,
  });
  expect(bounds(891.333355, false, true, true, true)).toMatchObject({
    visible: false,
  });
  expect(bounds(890, false, true, true)).toMatchObject({ visible: false });
  expect(bounds(891.333355, true, true, true)).toMatchObject({
    visible: false,
  });
});

it("hides native plugin views beneath the entire modal backdrop", () => {
  expect(bounds(891.333355, false, false, false, false, true)).toMatchObject({
    visible: false,
  });
});
