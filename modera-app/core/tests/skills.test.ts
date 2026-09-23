import { mkdtemp, writeFile, rm } from "node:fs/promises";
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
      "skills_execute",
    ]);
    expect(executor.definitions({ ...context, projectId: "two" })).toEqual([]);
    await writeFile(path, header + "Updated instructions");
    const result = await executor.execute(
      {
        id: "call",
        name: "skills_execute",
        input: { action: "read", skillId: id },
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

it("rejects oversized skills and missing metadata", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-invalid-skill-"));
  try {
    const path = join(root, "SKILL.md");
    await writeFile(path, "No front matter");
    await expect(localSkillSource(path)).rejects.toThrow("front matter");
    await writeFile(path, "x".repeat(20_001));
    await expect(localSkillSource(path)).rejects.toThrow("20 KB");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
