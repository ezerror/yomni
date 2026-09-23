import { expect, it } from "vitest";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { codingFixtures } from "../tools/agent-eval/coding-fixtures";
import { codingWorkspace } from "../tools/agent-eval/coding-workspace";

it.each(codingFixtures)(
  "$id oracle fails the broken state, passes repairs and rejects unrelated edits",
  async (fixture) => {
    const workspace = await codingWorkspace(fixture);
    try {
      for (const [index, stage] of fixture.stages.entries()) {
        workspace.setStage(index);
        expect((await workspace.checks()).passed).toBe(false);
        for (const [path, content] of Object.entries(stage.solution))
          await writeFile(join(workspace.root, path), content);
        expect((await workspace.checks()).passed).toBe(true);
      }
      await writeFile(join(workspace.root, "README.md"), "unrelated change");
      const result = await workspace.checks();
      expect(result.passed).toBe(false);
      expect(result.violations).toContain("README.md");
    } finally {
      await workspace.close();
    }
  },
  20000,
);
