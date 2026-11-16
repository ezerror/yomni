import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { migrateWorkspaceSkills } from "../src/yomni-directory-migration";
import { localSkill, readInstructions } from "../src/local-skill";

describe("Yomni skill migration", () => {
  it("preserves workspace skill bytes and stable identity while normalizing typed references", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "yomni-skills-upgrade-"));
    const old = join(workspace, ".pal/skills/example/SKILL.md");
    const text =
      "---\nname: Example\ndescription: Existing skill\nallowed-tools: [pal.fs.read]\nsource-validation:\n  provider: pal.example\n  service: pal.example.validate\n  reference: original\n---\nKeep pal.user prose intact.\n";
    mkdirSync(join(workspace, ".pal/skills/example"), { recursive: true });
    writeFileSync(old, text);
    await migrateWorkspaceSkills(workspace, new AbortController().signal);
    const current = join(workspace, ".yomni/skills/example/SKILL.md");
    const skill = await localSkill(current);
    expect(skill.metadata.id).toBe(
      "yomni.skills.local." +
        createHash("sha256").update(old).digest("hex").slice(0, 24),
    );
    expect(skill.validation).toEqual({
      provider: "yomni.example",
      service: "yomni.example.validate",
      reference: "original",
    });
    expect(skill.metadata.allowedTools).toEqual(["yomni.fs.read"]);
    expect(await readInstructions(skill)).toBe("Keep pal.user prose intact.\n");
    expect(readFileSync(current, "utf8")).toBe(text);
    expect(readFileSync(old, "utf8")).toBe(text);
  });
});
