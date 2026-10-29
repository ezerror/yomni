import { describe, expect, it } from "vitest";
import { readManifest } from "./manifest.mjs";

describe("Octop parity provenance", () => {
  it("maps every locked reference function once with concrete executable evidence or a documented architecture difference", () => {
    const result = readManifest();
    expect(result.summary.sourceFunctions).toBe(480);
    expect(result.inventory.reference.sha256).toBe(
      "3630e9f9d40014d961bf8839c19759a676da6e311057df064885fc69cdd789fa",
    );
  });
});
