import { expect, it } from "vitest";
import { WORKSPACE_MODE_KIND } from "@yomni/contracts";
import manifest from "../yomni-manifest.json";
import { workspaceModeKinds } from "../src/window-contributions";

it("registers the same workspace-mode schema advertised to other plugins", () => {
  const declared = manifest.declarations.provides.kinds.find(
    (kind) => kind.id === WORKSPACE_MODE_KIND,
  );
  expect(
    workspaceModeKinds.find((kind) => kind.id === WORKSPACE_MODE_KIND),
  ).toEqual(declared);
});
