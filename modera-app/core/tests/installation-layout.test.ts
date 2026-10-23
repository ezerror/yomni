import { expect, it } from "vitest";
import { assertLinkLayout } from "../apps/desktop/src/main/plugins/packages/installation-layout";

it("rejects link ancestors regardless of inventory order and Windows casing", () => {
  expect(() =>
    assertLinkLayout([
      { path: "Node_Modules/link/file.js", target: "packages/other" },
      { path: "node_modules/LINK", target: "packages/real" },
    ]),
  ).toThrow("cannot contain");
  expect(() =>
    assertLinkLayout([{ path: "receipt.JSON", target: "packages/other" }]),
  ).toThrow("reserved");
});

it("allows siblings with a shared name prefix without traversing links", () => {
  expect(() =>
    assertLinkLayout([
      { path: "node_modules/link", target: "packages/real" },
      { path: "node_modules/link-extra/file.js", target: "packages/other" },
      { path: "packages/real/file.js", target: "packages/other" },
    ]),
  ).not.toThrow();
});
