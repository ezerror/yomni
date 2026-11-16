import { it, expect } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ToolRegistry } from "@yomni/tool-runtime";
import { SkillRegistry } from "../../../packages/agent-host/src/skill-registry";

it("returns readable metadata and bounded immediate resource paths", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-skill-metadata-"));
  try {
    await mkdir(join(root, "references"));
    await writeFile(join(root, "SKILL.md"), "instructions");
    await writeFile(join(root, ".private"), "hidden");
    const tools = new ToolRegistry();
    const registry = new SkillRegistry(tools, () => true);
    registry.register("example", {
      id: "example.pdf",
      name: "PDF",
      description: "Read PDF",
      rootPath: root,
      read: async () => "instructions",
    });
    expect(
      tools.get("skill_execute")!.contribution.definitionForContext!({
        sessionId: "s",
        runId: "r",
        signal: new AbortController().signal,
      }).description,
    ).toContain("Read PDF");
    const execute = tools.get("skill_execute")!.contribution.execute;
    const context = {
      sessionId: "s",
      runId: "r",
      signal: new AbortController().signal,
    };
    const result = await execute({ skill: "example.pdf" }, context);
    expect(result).toContain(
      '<command-message>The "PDF" skill is loading</command-message>',
    );
    expect(result).toContain("instructions");
    expect(result).toContain("references/");
    expect(result).toContain("SKILL.md");
    expect(result).not.toContain(".private");
    registry.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
