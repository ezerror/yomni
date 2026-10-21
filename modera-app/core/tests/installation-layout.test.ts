import { expect, it } from "vitest";
import { assertInstallationLayout } from "../apps/desktop/src/main/plugins/packages/installation-tree";

it("rejects link ancestors regardless of inventory order and Windows casing", () => {
  expect(() =>
    assertInstallationLayout([
      { path: "Node_Modules/link/file.js", sha256: "test" },
      { path: "node_modules/LINK", target: "packages/real" },
    ]),
  ).toThrow("cannot contain");
  expect(() =>
    assertInstallationLayout([{ path: "receipt.JSON", sha256: "test" }]),
  ).toThrow("reserved");
});

it("allows siblings with a shared name prefix without traversing links", () => {
  expect(() =>
    assertInstallationLayout([
      { path: "node_modules/link", target: "packages/real" },
      { path: "node_modules/link-extra/file.js", sha256: "test" },
      { path: "packages/real/file.js", sha256: "test" },
    ]),
  ).not.toThrow();
});
