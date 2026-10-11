import { it, expect } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { builtPlugin } from "./built-plugin";
import { localSkillSource } from "../apps/desktop/src/main/plugins/local-skill-source";

it("reviews an extracted experience, displays its draft and removes it when forgotten", async () => {
  const storagePath = await mkdtemp(join(tmpdir(), "experience-ui-"));
  const controller = new AbortController();
  const context = {
    projectId: "p",
    sessionId: "s",
    runId: "r",
    signal: controller.signal,
  };
  // The plugin is loaded from its built package, so `resourcePath` already
  // carries the compiled worker and nothing here reaches into plugins/*/src.
  const fixture = await builtPlugin("memory");
  try {
    const plugin = await fixture.module.activate({
      pluginId: fixture.source.manifest.id,
      resourcePath: fixture.resourcePath,
      storagePath,
      signal: controller.signal,
      grantedPermissions: new Set(fixture.source.manifest.permissions),
      config: {
        read: async () => ({
          revision: 1,
          values: { automaticLearning: true },
          inherited: {},
          overrides: {},
          sources: {},
        }),
      },
    });
    const experience = {
      failure: { text: "Missing configuration", sourceId: "f" },
      fix: { text: "Generate configuration", sourceId: "x" },
      verification: { text: "Target test passed", sourceId: "v" },
    };
    await plugin!.runCompleted!(
      {
        ...context,
        messages: ["f", "x", "v"].map((id) => ({ id, role: "tool", text: id })),
      },
      {
        signal: controller.signal,
        generate: async () =>
          JSON.stringify({
            memories: [{ text: "Recovery", sourceId: "v", experience }],
          }),
      },
    );
    const tool = plugin!.tools![0]!;
    const panel = plugin!.ui![0]!;
    const request = { id: panel.id, sessionId: "s", locale: "zh-CN" };
    const list = (await tool.execute({ action: "list" }, context)) as {
      memories: { id: string; scope: string; revision: number }[];
    };
    const memory = list.memories[0]!;
    expect(JSON.stringify(await panel.render(request, context))).not.toContain(
      "生成 Skill 草稿",
    );
    await panel.act!(
      { id: "confirm", value: JSON.stringify(memory) },
      context,
      request,
    );
    await panel.act!({ id: "details", value: memory.id }, context, request);
    expect(
      await tool.execute(
        { action: "validate", id: memory.id, revision: 2 },
        context,
      ),
    ).toMatchObject({ usable: true });
    expect(
      await tool.execute(
        { action: "validate", id: memory.id, revision: 2 },
        { ...context, projectId: "other" },
      ),
    ).toMatchObject({ usable: false, reason: "source_unavailable" });
    await panel.act!(
      { id: "draftSkill", value: JSON.stringify({ ...memory, revision: 2 }) },
      context,
      request,
    );
    const draft = JSON.stringify(await panel.render(request, context));
    expect(draft).toContain("Skill 草稿（未安装、未启用）");
    expect(draft).toContain("Generate configuration");
    expect(draft).toContain("Required source check");
    expect(draft).toContain("查看失败依据");
    expect(draft).toContain("查看修复依据");
    const draftView = await panel.render(request, context);
    const exportButton = draftView.children.find(
      (node) => node.type === "button" && node.action === "exportSkill",
    );
    if (!exportButton || exportButton.type !== "button")
      throw new Error("Missing skill export action");
    const draftId = JSON.parse(exportButton.value!).id;
    const exported = (await tool.execute(
      { action: "export_skill", id: draftId },
      context,
    )) as { path: string };
    expect(exported.path).toMatch(/SKILL\.md$/);
    const source = await localSkillSource(exported.path);
    expect(source.manifest.skills?.[0]?.sourceValidation?.pluginId).toBe(
      "modera.memory",
    );
    const reference = source.manifest.skills![0]!.sourceValidation!.reference;
    expect(await plugin!.validateSkillSource!(reference, context)).toBe(true);
    expect(source.manifest.name).toContain("memory-");
    const module = await source.load();
    expect(module.activate).toBeTypeOf("function");
    await panel.act!(
      {
        id: "edit",
        value: JSON.stringify({
          context: JSON.stringify({ ...memory, revision: 2 }),
          text: "Changed experience",
        }),
      },
      context,
      request,
    );
    expect(JSON.stringify(await panel.render(request, context))).toContain(
      "Skill 草稿已过期",
    );
    expect(
      await tool.execute(
        { action: "validate", id: memory.id, revision: 2 },
        context,
      ),
    ).toMatchObject({ usable: false, reason: "source_changed" });
    await expect(
      tool.execute({ action: "export_skill", id: draftId }, context),
    ).rejects.toThrow("Revalidate");
    await panel.act!(
      { id: "forget", value: JSON.stringify({ ...memory, revision: 3 }) },
      context,
      request,
    );
    const forgotten = JSON.stringify(await panel.render(request, context));
    expect(forgotten).toContain("草稿来源已删除");
    expect(forgotten).not.toContain("Generate configuration");
    expect(await plugin!.validateSkillSource!(reference, context)).toBe(false);
    expect(
      await tool.execute(
        { action: "validate", id: memory.id, revision: 3 },
        context,
      ),
    ).toMatchObject({ usable: false, reason: "source_unavailable" });
  } finally {
    controller.abort();
    await fixture.module.deactivate?.();
    await rm(storagePath, { recursive: true, force: true });
  }
});
