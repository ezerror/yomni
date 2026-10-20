import { afterEach, expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolRegistry } from "@modera/agent-host";
import type {
  PromptDocumentBlock,
  ModelRequest,
  SessionId,
  RunId,
} from "@modera/contracts";
import { PluginService } from "../apps/desktop/src/main/plugins/plugin-service";
import { pluginPath } from "../tools/workspace-paths.mjs";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

it("loads the real prompt manager, resolves workspace provenance and applies saved edits to real default Agent requests", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-prompt-integration-"));
  roots.push(root);
  const workspace = join(root, "project");
  await mkdir(workspace);
  await writeFile(
    join(workspace, "AGENTS.md"),
    "项目原文：使用 TypeScript。",
    "utf8",
  );
  const defaults = join(root, "default.yml");
  await writeFile(
    defaults,
    "version: 1\nprofile: default\nprofiles:\n  default:\n    services:\n      host:\n        agent: { provider: pal.default-agent, service: pal.default-agent.runtime }\n    plugins:\n      pal.default-agent: { enabled: true }\n      modera.prompt-manager: { enabled: true }\n      modera.instructions: { enabled: true }\n",
  );
  const service = new PluginService(
    join(root, "prefs.json"),
    join(root, "storage"),
    new ToolRegistry(),
    [],
    {
      pluginDirectories: [pluginPath()],
      trustedBundled: {
        "pal.default-agent": pluginPath("default-agent"),
        "pal.prompt-manager": pluginPath("prompt-manager"),
        "modera.instructions": pluginPath("instructions"),
      },
      defaultComposition: defaults,
      projects: () => [{ id: "one", path: workspace }],
    },
  );
  try {
    await service.initialize();
    expect(
      service
        .settingsList("one")
        .find((page) => page.id === "pal.prompt-manager")?.width,
    ).toBe("wide");
    const snapshot = service.settingsSnapshot(
      "pal.prompt-manager",
      "one",
      "zh-CN",
    );
    expect(snapshot.data.pluginNames?.["pal.default-agent"]).toBe(
      service
        .list("one")
        .plugins.find((item) => item.manifest.id === "pal.default-agent")
        ?.manifest.locales?.["zh-CN"]?.name ??
        service
          .list("one")
          .plugins.find((item) => item.manifest.id === "pal.default-agent")
          ?.manifest.name,
    );
    const state = (await service.settingsAction("pal.prompt-manager", "one", {
      id: "pal.prompt-manager.read",
      value: JSON.stringify({ scope: "project" }),
    })) as { revision: number; blocks: PromptDocumentBlock[] };
    const base = state.blocks.find((block) => block.kind === "base")!;
    const project = state.blocks.find((block) => block.source === "AGENTS.md")!;
    expect(base.owner).toBe("pal.default-agent");
    expect(project.owner).toBe("modera.instructions");
    expect(project.text).toContain("项目原文");
    await service.settingsAction("pal.prompt-manager", "one", {
      id: "pal.prompt-manager.save",
      value: JSON.stringify({
        scope: "project",
        revision: state.revision,
        edits: [
          {
            owner: base.owner,
            id: base.id,
            originalText: base.text,
            text: "用户编辑的基础提示词",
          },
          {
            owner: project.owner,
            id: project.id,
            originalText: project.text,
            text: "用户编辑的项目提示词",
          },
        ],
      }),
    });
    const requests: ModelRequest[] = [];
    async function run(projectId: string) {
      const agent = service.createAgent({
        model: {
          async *stream(request) {
            requests.push(request);
            yield { type: "completed" as const };
          },
        },
        collectPromptSections: (request) =>
          service.collectPromptSections(request),
      });
      for await (const _ of agent.run({
        sessionId: "s" as SessionId,
        runId: "r" as RunId,
        projectId,
        workspacePath: workspace,
        tools: [],
        messages: [
          { id: "m", role: "user", createdAt: "now", content: "hello" },
        ],
        signal: new AbortController().signal,
      })) {
        /* consume */
      }
      return requests.at(-1)!.messages[0]!.content;
    }
    expect(await run("one")).toContain("用户编辑的基础提示词");
    expect(await run("one")).toContain("用户编辑的项目提示词");
    await service.setEnabled("pal.prompt-manager", null, false);
    const restored = await run("one");
    expect(restored).toContain("你是 Modera");
    expect(restored).toContain("项目原文");
    expect(restored).not.toContain("用户编辑的项目提示词");
  } finally {
    await service.close();
  }
});
