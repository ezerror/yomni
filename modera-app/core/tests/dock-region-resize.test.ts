import { describe, expect, it } from "vitest";
import { rightRegionDragAction } from "../apps/desktop/src/renderer/src/features/panels/dock-region-resize";

describe("right region drag", () => {
  it("hides at the right edge and expands at the left edge", () => {
    expect(rightRegionDragAction(100, 1200)).toBe("hide");
    expect(rightRegionDragAction(-40, 1200)).toBe("hide");
    expect(rightRegionDragAction(1100, 1200)).toBe("expand");
    expect(rightRegionDragAction(1300, 1200)).toBe("expand");
    expect(rightRegionDragAction(101, 1200)).toBe("resize");
    expect(rightRegionDragAction(1099, 1200)).toBe("resize");
  });

  it("keeps a normal resize range in narrow windows", () => {
    expect(rightRegionDragAction(60, 400)).toBe("hide");
    expect(rightRegionDragAction(340, 400)).toBe("expand");
    expect(rightRegionDragAction(200, 400)).toBe("resize");
  });
});
