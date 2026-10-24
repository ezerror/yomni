import { expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadBundledSkills,
  readBundledSkillCatalog,
} from "../src/main/plugins/bundled-skill-catalog";

it("loads arbitrary bundled skill identities from the same resource catalog", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-skill-catalog-"));
  try {
    const skills = [
      { id: "example.research", path: "research/SKILL.md" },
      { id: "another.review", path: "review/SKILL.md" },
    ];
    for (const skill of skills) {
      await mkdir(join(root, skill.path, ".."), { recursive: true });
      await writeFile(
        join(root, skill.path),
        "# Instructions\nFollow the project rules.",
      );
    }
    await writeFile(join(root, "catalog.json"), JSON.stringify({ skills }));
    expect(await readBundledSkillCatalog(root)).toEqual(skills);
    expect(
      (await loadBundledSkills(root)).map((source) => ({
        id: source.manifest.id,
        kind: source.manifest.kind,
      })),
    ).toEqual(skills.map((skill) => ({ id: skill.id, kind: "skill" })));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
