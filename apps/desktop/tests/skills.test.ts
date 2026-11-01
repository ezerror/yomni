import { ExecutionResources } from "../src/main/services/execution-resources";
import {
  mkdtemp,
  writeFile,
  rm,
  mkdir,
  symlink,
  realpath,
  readFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ToolRegistry, ToolExecutor } from "@anypal/agent-host";
import { PluginService } from "../src/main/plugins/plugin-service";
import { conversationDataSource } from "../src/main/plugins/embedded/conversation-data";
import { ArtifactDirectories } from "../src/main/plugins/files/artifact-directories";
import { localSkillSource } from "../src/main/plugins/local-skill-source";
import { loadBundledSkills } from "../src/main/plugins/bundled-skill-catalog";
import { ExtensionTools } from "../src/main/extensions/extension-tools";
import { AttachmentService } from "../src/main/extensions/attachment-service";
import { SkillInstaller } from "../src/main/extensions/skill-installer";
import { McpService } from "../src/main/mcp/mcp-service";
import { ConversationService } from "../src/main/services/conversation-service";
import { JsonConversationRepository } from "../src/main/infrastructure/json-conversation-repository";

it("activates the shipped visualization plugin and revokes its tools, skill and UI together", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-shipped-visualize-"));
  const directory =
    process.env.PAL_VISUALIZE_TEST_DIRECTORY ??
    join(import.meta.dirname, "../../../plugins/visualize");
  await mkdir(join(root, "bundled"));
  await symlink(directory, join(root, "bundled/visualize"), "junction");
  const registry = new ToolRegistry();
  const conversations = new ConversationService(
    new JsonConversationRepository(join(root, "sessions")),
  );
  const conversation = await conversations.create("one");
  const service = new PluginService(
    join(root, "prefs.json"),
    join(root, "storage"),
    registry,
    [],
    {
      defaultComposition: join(import.meta.dirname, "../config/default.yml"),
      pluginDirectories: [join(root, "bundled")],
      trustedBundled: { "pal.visualize": directory },
      embeddedSources: [conversationDataSource(conversations).source],
      artifactDirectories: new ArtifactDirectories(
        join(root, "storage"),
        (context) =>
          conversations.get(context.sessionId as typeof conversation.id),
      ),
      workspaces: new ExecutionResources(() => [
        { id: "one", path: join(root, "one") },
      ]),
    },
  );
  try {
    // An existing user configuration must inherit newly shipped defaults.
    await writeFile(
      join(root, "config.yml"),
      "version: 1\nprofiles:\n  default:\n    plugins: {}\n",
    );
    await service.initialize();
    const status = service
      .list("one")
      .plugins.find((item) => item.manifest.id === "pal.visualize");
    expect(status?.origin, JSON.stringify(service.list("one"))).toBe("bundled");
    expect(status?.granted).toBe(true);
    expect(status?.manifest.kind).not.toBe("skill");
    expect(status?.manifest.permissions).toContain("pal.browser.control");
    expect(
      status?.effectiveEnabled,
      JSON.stringify({
        state: status?.state,
        error: status?.error,
        issues: status?.issues,
      }),
    ).toBe(true);
    expect(
      registry
        .entries()
        .filter((x) => x.ownerPluginId === "pal.visualize")
        .map((x) => x.contribution.definition.id)
        .sort(),
    ).toEqual(["ui_preview", "ui_publish", "ui_read"]);
    expect(
      service
        .uiList("one")
        .some(
          (x) =>
            x.owner === "pal.visualize" && x.contentDirective === "visualize",
        ),
    ).toBe(true);
    const executor = new ToolExecutor(registry, async () => true);
    const context = {
      projectId: "one",
      sessionId: conversation.id,
      runId: "r",
      signal: new AbortController().signal,
    };
    expect(executor.definitions(context).map((tool) => tool.id)).toContain(
      "skill_execute",
    );
    for (const skill of ["visualize", "pal.visualize"]) {
      const result = await executor.execute(
        { id: skill, name: "skill_execute", input: { skill } },
        context,
      );
      expect(result).toContain("ui_preview");
      expect(result).toContain("ui_publish");
      expect(result).toContain("tweak.md");
      expect(result).toContain("calendar.md");
      expect(result).not.toContain("Skill unavailable");
      expect(result.startsWith("<command-message>")).toBe(true);
      expect(result).not.toContain("Partial result preview");
    }
    const skillRoot = service
      .list("one")
      .plugins.find((item) => item.manifest.id === "pal.visualize")
      ?.skills[0]?.rootPath;
    expect(skillRoot).toBeTruthy();
    expect(await realpath(skillRoot!)).toBe(
      await realpath(join(directory, "skills/visualize")),
    );
    const attachments = new AttachmentService(join(root, "attachments"));
    new ExtensionTools(
      new SkillInstaller(join(root, "skills"), service, attachments),
      attachments,
      service,
      new McpService(registry, service.config),
      new ConversationService(
        new JsonConversationRepository(join(root, "sessions")),
      ),
    ).register(registry);
    const resourceReader = registry.get("skill_resource_read")!.contribution;
    for (const path of [
      "tweak.md",
      "widgets/calendar.md",
      "examples/calendar.html",
    ])
      expect(
        await resourceReader.execute({ skillId: "visualize", path }, context),
      ).toMatchObject({
        content: await readFile(join(skillRoot!, path), "utf8"),
      });
    // Default enablement must still respect an explicit project disable.
    await service.setEnabled("pal.visualize", false);
    expect(
      service
        .list("one")
        .plugins.find((item) => item.manifest.id === "pal.visualize")
        ?.effectiveEnabled,
    ).toBe(false);
    expect(executor.definitions(context).map((x) => x.id)).not.toContain(
      "ui_publish",
    );
    expect(service.uiList("one").some((x) => x.owner === "pal.visualize")).toBe(
      false,
    );
    const disabled = await executor.execute(
      { id: "disabled", name: "skill_execute", input: { skill: "visualize" } },
      context,
    );
    expect(disabled).toMatch(/Skill unavailable|TOOL_UNAVAILABLE/);
    await expect(
      resourceReader.execute(
        { skillId: "visualize", path: "tweak.md" },
        context,
      ),
    ).rejects.toThrow("Skill unavailable");
  } finally {
    await service.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("imports a standalone skill, exposes one scoped loader and reads its current body on demand", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-skill-test-"));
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
      {
        workspaces: new ExecutionResources(() => [
          { id: "one", path: join(root, "one") },
        ]),
      },
    );
    await service.initialize();
    await service.importDirectory(path, "skill");
    const id = service.list("one").plugins[0]!.manifest.id;
    expect(registry.entries()).toHaveLength(0);
    await service.setEnabled(id, true);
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
    expect(executor.definitions({ ...context, projectId: "two" })).toHaveLength(
      1,
    );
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
    await service.setEnabled(id, false);
    expect(registry.entries()).toHaveLength(0);
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("loads an app-bundled SKILL.md as an enabled skill without a plugin package or grant", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-bundled-skill-test-"));
  try {
    const skillFile = join(root, "SKILL.md");
    const composition = join(root, "default.yml");
    await writeFile(
      skillFile,
      "---\nname: find-skills\ndescription: Find a useful skill\n---\nUse the skill list first.",
    );
    await writeFile(
      composition,
      "version: 1\nprofile: default\nprofiles:\n  default:\n    plugins:\n      pal.find-skills: { enabled: true }\n",
    );
    const registry = new ToolRegistry();
    const service = new PluginService(
      join(root, "prefs.json"),
      join(root, "storage"),
      registry,
      [],
      {
        defaultComposition: composition,
        bundledSkills: [await localSkillSource(skillFile, "pal.find-skills")],
        workspaces: new ExecutionResources(() => [
          { id: "one", path: join(root, "one") },
        ]),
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
        input: { skill: "pal.find-skills" },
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
  const root = await mkdtemp(join(tmpdir(), "pal-invalid-skill-"));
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
