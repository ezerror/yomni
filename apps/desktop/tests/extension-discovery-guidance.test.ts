import { expect, it } from "vitest";
import { readPluginManifest } from "@anypal/plugin-host/testing";
import { fileURLToPath } from "node:url";
const manifest = readPluginManifest(
  fileURLToPath(new URL("../../../plugins/extensions", import.meta.url)),
);

it("selects discovery capabilities from the available catalog without requiring a named skill", () => {
  const section = manifest.promptSections![0]!;
  if (section.mode !== "static")
    throw new Error("Discovery guidance must be static");
  const guidance = section.text;
  expect(guidance).toContain("based on its description");
  expect(guidance).toContain("If none is available");
  expect(guidance).not.toContain("find-skills");
  expect(guidance).not.toContain("grill me");
  expect(guidance).toContain("do not reroute it through extensions_manage");
  expect(guidance).toContain("Verify command success");
});
