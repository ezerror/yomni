import { expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { buildCandidate } from "../../../packages/plugin-build/dist/build.mjs";
import { revisionPackage } from "../src/main/plugins/plugin-revisions";

it.each(["frontend", "node"])(
  "compiles the complete shipped %s project panel as an independent candidate",
  async (runtime) => {
    const sources = JSON.parse(
      await readFile(
        new URL(
          `../../../plugins/plugin-manager/skills/plugin-development/examples/project-panel-${runtime}.json`,
          import.meta.url,
        ),
        "utf8",
      ),
    );
    const candidate = revisionPackage(sources);
    expect(candidate.manifest.permissions).toEqual([
      "yomni.app-projects.read",
      "yomni.app-projects.write",
    ]);
    const artifact = await buildCandidate(sources);
    expect(artifact["dist/ui/index.html"]).toContain('src="./main.js"');
    expect(artifact["dist/ui/main.js"]).toContain("projectOperations");
    expect(artifact["dist/ui/yomni-ui.css"]).toContain("yomni-plugin-button");
    if (runtime === "node") {
      expect(artifact["dist/index.js"]).toContain("project_lens_summary");
      expect(candidate.manifest.tools?.[0]?.id).toBe("project_lens_summary");
    } else expect(candidate.manifest.lightweight?.frontend).toBe("main");
  },
);
