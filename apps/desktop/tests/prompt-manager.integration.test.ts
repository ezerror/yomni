import { afterEach, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  PromptDocumentBlock,
  ModelRequest,
  SessionId,
  RunId,
} from "@yomni/contracts";
import { PluginService } from "../src/main/plugins/plugin-service";
import { parsePluginManifest } from "@yomni/plugin-host";
import { AGENT_RUNTIME_CONTRACT } from "@yomni/contracts";
import { AGENT_SUPPORT_PROVIDER_CONTRACTS } from "@yomni/contracts/agent-support";
import { AgentSupportClient } from "@yomni/plugin-sdk/agent-support";
import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import { builtOwnerSource } from "../../../tools/test-fixtures/agent-tools-runtime";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

it("loads the real prompt manager, resolves workspace provenance and applies saved edits to real default Agent requests", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-prompt-integration-"));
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
    "version: 1\nprofile: default\nprofiles:\n  default:\n    services:\n      host:\n        agent: { provider: yomni.default-agent, service: yomni.default-agent.runtime }\n    plugins:\n      yomni.default-agent: { enabled: true }\n      yomni.prompt-manager: { enabled: true }\n      yomni.agent-support: { enabled: true }\n      example.prompt-run: { enabled: true }\n      example.project-policy: { enabled: true }\n",
  );
  const owners = ["agent-support", "default-agent", "prompt-manager"].map(
    builtOwnerSource,
  );
  const service = new PluginService(
    join(root, "prefs.json"),
    join(root, "storage"),
    [
      ...owners,
      {
        manifest: parsePluginManifest({
          apiVersion: 1,
          id: "example.project-policy",
          name: "Project policy fixture",
          version: "0.0.0",
          main: "fixture.cjs",
          permissions: ["yomni.agent-support.read", "yomni.fs.read"],
          declarations: {},
          promptSections: [
            {
              id: "example.project-policy.agents",
              description: "AGENTS.md",
              mode: "dynamic",
            },
          ],
          provides: {
            "example.project-policy.agent-support.prompts":
              AGENT_SUPPORT_PROVIDER_CONTRACTS.prompts,
          },
        }),
        load: async () => ({
          activate: async (host) =>
            agentSupportContributions(host, {
              promptSections: [
                {
                  id: "example.project-policy.agents",
                  // This ordinary provider owns its project policy lookup. Settings
                  // inspection has project scope but needs no synthetic Run/workspace.
                  provide: async (request) => {
                    request.signal.throwIfAborted();
                    return request.projectId === "one"
                      ? readFile(join(workspace, "AGENTS.md"), "utf8")
                      : undefined;
                  },
                },
              ],
            }),
        }),
      },
      {
        manifest: parsePluginManifest({
          apiVersion: 1,
          id: "example.prompt-run",
          name: "Prompt integration consumer",
          version: "1.0.0",
          main: "fixture.cjs",
          permissions: [
            "yomni.agent-support.read",
            "yomni.agent-support.intercept",
          ],
          declarations: {},
          consumes: {
            agent: { ...AGENT_RUNTIME_CONTRACT, autoBind: true },
            prompts: {
              contract: "yomni.agent-support.prompts",
              apiVersion: 1,
              autoBind: true,
            },
          },
        }),
        load: async () => ({ activate: async () => ({}) }),
      },
    ],
    {
      pluginDirectories: [],
      trustedBundled: Object.fromEntries(
        owners.map((source) => [source.manifest.id, source.resourcePath!]),
      ),
      defaultComposition: defaults,
    },
  );
  try {
    await service.initialize();
    // Explicit fixture consent; composition alone must never grant activation.
    for (const source of owners)
      await service.setEnabled(source.manifest.id, true);
    await service.setEnabled("example.project-policy", true);
    await service.setEnabled("example.prompt-run", true);
    expect(service.list().errors).toEqual([]);
    expect(
      service
        .settingsList("one")
        .find((page) => page.id === "yomni.prompt-manager")?.width,
    ).toBe("wide");
    const snapshot = service.settingsSnapshot(
      "yomni.prompt-manager",
      "one",
      "zh-CN",
    );
    expect(snapshot.data.pluginNames?.["yomni.default-agent"]).toBe(
      service
        .list("one")
        .plugins.find((item) => item.manifest.id === "yomni.default-agent")
        ?.manifest.locales?.["zh-CN"]?.name ??
        service
          .list("one")
          .plugins.find((item) => item.manifest.id === "yomni.default-agent")
          ?.manifest.name,
    );
    const state = (await service.settingsCommand(
      "yomni.prompt-manager",
      "one",
      "yomni.prompt-manager.read",
      { scope: "project" },
      { signal: new AbortController().signal, locale: "en" },
    )) as { revision: number; blocks: PromptDocumentBlock[] };
    const base = state.blocks.find((block) => block.kind === "base")!;
    const project = state.blocks.find((block) => block.source === "AGENTS.md")!;
    expect(base.owner).toBe("yomni.default-agent");
    expect(project.owner).toBe("example.project-policy");
    expect(project.text).toContain("项目原文");
    await service.settingsCommand(
      "yomni.prompt-manager",
      "one",
      "yomni.prompt-manager.save",
      {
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
      },
      { signal: new AbortController().signal, locale: "en" },
    );
    const requests: ModelRequest[] = [];
    async function run(projectId: string) {
      const signal = new AbortController().signal;
      const support = new AgentSupportClient({
        prompts: service.serviceHandle(
          "example.prompt-run",
          "prompts",
          projectId,
        ),
      });
      const agent = service.serviceHandle(
        "example.prompt-run",
        "agent",
        projectId,
      );
      const dependencies: import("@yomni/contracts").AgentRuntimeDependencies =
        {
          model: {
            async *stream(request) {
              requests.push(request);
              yield { type: "completed" as const };
            },
          },
          collectPromptSections: ({ signal, ...request }) =>
            support
              .withScope({ projectId, sessionId: request.sessionId, signal })
              .collectPromptSections(request),
          transformPromptDocument: (blocks, { signal, ...request }) =>
            support
              .withScope({ projectId, sessionId: request.sessionId, signal })
              .transformPromptDocument(blocks, request),
        };
      for await (const _ of agent.stream(
        "run",
        {
          dependencies,
          request: {
            sessionId: "s" as SessionId,
            runId: "r" as RunId,
            projectId,
            workspacePath: workspace,
            tools: [],
            messages: [
              { id: "m", role: "user", createdAt: "now", content: "hello" },
            ],
            signal,
          },
        },
        { projectId, sessionId: "s", signal },
      )) {
        /* consume */
      }
      return requests.at(-1)!.messages[0]!.content;
    }
    expect(await run("one")).toContain("用户编辑的基础提示词");
    expect(await run("one")).toContain("用户编辑的项目提示词");
    await service.setEnabled("yomni.prompt-manager", false);
    const restored = await run("one");
    expect(restored).toContain("你是 Yomni");
    expect(restored).toContain("项目原文");
    expect(restored).not.toContain("用户编辑的项目提示词");
  } finally {
    await service.close();
  }
});
