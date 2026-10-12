import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ToolRegistry, ToolExecutor } from "@modera/agent-host";
import { PluginService } from "../apps/desktop/src/main/plugins/plugin-service";
import { localSkillSource } from "../apps/desktop/src/main/plugins/local-skill-source";

it("imports a standalone skill, exposes one scoped loader and reads its current body on demand", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-skill-test-"));
  try {
    const path = join(root, "SKILL.md");
    const header =
      "---\nname: Review\ndescription: Review code carefully\n---\n";
    await writeFile(path, header + "Initial instructions");
    const registry = new ToolRegistry();
    const service = new PluginService(
      join(root, "prefs.json"),
      join(root, "storage"),
      registry,
      [],
      { projects: () => [{ id: "one", path: join(root, "one") }] },
    );
    await service.initialize();
    await service.importDirectory(path, "skill");
    const id = service.list("one").plugins[0]!.manifest.id;
    expect(registry.entries()).toHaveLength(0);
    await service.setEnabled(id, "one", true);
    const executor = new ToolExecutor(registry, async () => true);
    const context = {
      projectId: "one",
      sessionId: "s",
      runId: "r",
      signal: new AbortController().signal,
    };
    expect(executor.definitions(context).map((tool) => tool.id)).toEqual([
      "skill_execute",
    ]);
    expect(executor.definitions({ ...context, projectId: "two" })).toEqual([]);
    await writeFile(path, header + "Updated instructions");
    const result = await executor.execute(
      {
        id: "call",
        name: "skill_execute",
        input: { skill: id },
      },
      context,
    );
    expect(result).toContain("Updated instructions");
    await service.setEnabled(id, "one", false);
    expect(registry.entries()).toHaveLength(0);
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("loads an app-bundled SKILL.md as an enabled skill without a plugin package or grant", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-bundled-skill-test-"));
  try {
    const skillFile = join(root, "SKILL.md");
    const composition = join(root, "default.yml");
    await writeFile(
      skillFile,
      "---\nname: find-skills\ndescription: Find a useful skill\n---\nUse the skill list first.",
    );
    await writeFile(
      composition,
      "version: 1\nprofile: default\nprofiles:\n  default:\n    plugins:\n      modera.find-skills: { enabled: true }\n",
    );
    const registry = new ToolRegistry();
    const service = new PluginService(
      join(root, "prefs.json"),
      join(root, "storage"),
      registry,
      [],
      {
        defaultComposition: composition,
        bundledSkills: [
          await localSkillSource(skillFile, "modera.find-skills"),
        ],
        projects: () => [{ id: "one", path: join(root, "one") }],
      },
    );
    await service.initialize();
    const status = service.list("one").plugins[0]!;
    expect(status.manifest.kind).toBe("skill");
    expect(status.origin).toBe("bundled");
    expect(status.effectiveEnabled).toBe(true);
    expect(status.granted).toBe(true);
    const executor = new ToolExecutor(registry, async () => true);
    const result = await executor.execute(
      {
        id: "call",
        name: "skill_execute",
        input: { skill: "modera.find-skills" },
      },
      {
        projectId: "one",
        sessionId: "s",
        runId: "r",
        signal: new AbortController().signal,
      },
    );
    expect(result).toContain("Use the skill list first.");
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("uses directory fallback metadata and rejects oversized skills", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-invalid-skill-"));
  try {
    const path = join(root, "SKILL.md");
    await writeFile(path, "No front matter");
    expect((await localSkillSource(path)).manifest.name).toBe(
      root.split(/[\\/]/).at(-1),
    );
    await writeFile(path, "x".repeat(20_001));
    await expect(localSkillSource(path)).rejects.toThrow("20 KB");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("vendors the pinned upstream find-skills resource unchanged", async () => {
  const source = await readFile(
    new URL("../skills/find-skills/SKILL.md", import.meta.url),
  );
  expect(createHash("sha256").update(source).digest("hex")).toBe(
    "c00eeea0e13e74fe4a9d84ba0a8542205a1b736d65f13134fe1a6647eb14976f",
  );
});
