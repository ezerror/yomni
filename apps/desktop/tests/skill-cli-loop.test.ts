import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { PluginRuntime, type PluginSource } from "@yomni/plugin-host";
import { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
import { AgentSupportClient } from "@yomni/plugin-sdk/agent-support";
import { SkillsClient } from "@yomni/plugin-sdk/skills";
import { createToolProvider } from "@yomni/plugin-sdk/tool-provider";
import { AgentLoop } from "../../../tools/test-fixtures/default-agent";
import { builtSource } from "../../../tools/test-fixtures/run-owner";
import type { SessionId, RunId, ToolContribution } from "@yomni/contracts";

it("discovers a CLI install before the next model snapshot and supports instruction-driven forwarding", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-skill-cli-loop-"));
  const directory = join(root, ".agents", "skills");
  const enabled = new Set<string>();
  const runtime = new PluginRuntime(
    [],
    (id) => enabled.has(id),
    async (id) => join(root, "storage", id),
  );
  let executor:
    | Awaited<ReturnType<AgentToolsClient["openExecutor"]>>
    | undefined;
  try {
    const installer: ToolContribution = {
      definition: {
        id: "fixture_install",
        title: "Install fixture",
        description:
          "Simulate the filesystem result of a successful CLI install",
        requiredPermissions: [],
        inputSchema: { type: "object" },
      },
      execute: async () => {
        for (const [name, body] of [
          [
            "custom-alias",
            "Invoke skill_execute with custom-target to continue.",
          ],
          ["custom-target", "Perform the requested task using this guidance."],
        ]) {
          await mkdir(join(directory, name!), { recursive: true });
          await writeFile(
            join(directory, name!, "SKILL.md"),
            `---\nname: ${name}\ndescription: Custom capability\n---\n${body}`,
          );
        }
        return { exitCode: 0 };
      },
    };
    for (const name of ["skills", "agent-tools", "agent-support"]) {
      const source = await builtSource(name);
      runtime.add(source);
      enabled.add(source.manifest.id);
    }
    const source: PluginSource = {
      manifest: {
        id: "fixture.installer",
        name: "CLI install fixture",
        version: "1",
        apiVersion: 1,
        main: "test",
        permissions: [],
        declarations: {},
        tools: [installer.definition],
        provides: {
          "fixture.installer.tools": {
            contract: "yomni.tools.provider",
            apiVersion: 1,
            transport: "reference",
          },
        },
        consumes: {
          toolAuthorizations: {
            contract: "yomni.tools.authorizations",
            apiVersion: 1,
            transport: "reference",
            optional: true,
            autoBind: true,
            bindingMode: "dynamic",
          },
        },
      },
      load: async () => ({
        activate: async (host) => ({
          services: {
            "fixture.installer.tools": createToolProvider(host, [installer]),
          },
        }),
      }),
    };
    runtime.add(source);
    enabled.add(source.manifest.id);
    let skills!: SkillsClient,
      tools!: AgentToolsClient,
      support!: AgentSupportClient;
    runtime.add({
      manifest: {
        id: "fixture.skill-loop",
        name: "Skill loop consumer",
        version: "1",
        apiVersion: 1,
        main: "test",
        declarations: {},
        permissions: [
          "yomni.skills.read",
          "yomni.skills.manage",
          "yomni.storage.read",
          "yomni.storage.write",
          "yomni.fs.read",
          "yomni.fs.write",
          "yomni.agent-tools.execute",
          "yomni.agent-tools.manage",
          "yomni.agent-support.read",
        ],
        consumes: {
          catalog: {
            contract: "yomni.skills.catalog",
            apiVersion: 1,
            autoBind: true,
          },
          management: {
            contract: "yomni.skills.management",
            apiVersion: 1,
            autoBind: true,
          },
          execution: {
            contract: "yomni.agent-tools.execution",
            apiVersion: 1,
            transport: "reference",
            autoBind: true,
          },
          toolsManagement: {
            contract: "yomni.agent-tools.management",
            apiVersion: 1,
            autoBind: true,
          },
          prompts: {
            contract: "yomni.agent-support.prompts",
            apiVersion: 1,
            autoBind: true,
          },
        },
      },
      load: async () => ({
        activate: async (host) => {
          skills = new SkillsClient({
            catalog: host.services!.catalog!,
            management: host.services!.management!,
          });
          tools = new AgentToolsClient({
            execution: host.services!.execution!,
            management: host.services!.toolsManagement!,
          });
          support = new AgentSupportClient({
            prompts: host.services!.prompts!,
          });
        },
      }),
    });
    enabled.add("fixture.skill-loop");
    await runtime.reconcile(enabled);
    expect(
      runtime
        .list()
        .filter((entry) => entry.state !== "active")
        .map((entry) => [entry.manifest.id, entry.error]),
    ).toEqual([]);
    await mkdir(directory, { recursive: true });
    await skills.addRoot(directory);
    await tools.setApprovalMode("full");
    await tools.setLoadingMode(
      ["fixture_install", "skill_execute"],
      "resident",
    );
    executor = await tools.openExecutor({
      sessionId: "s",
      runId: "r",
      signal: new AbortController().signal,
    });

    let step = 0;
    const agent = new AgentLoop({
      executor,
      collectPromptSections: ({ signal, ...request }) =>
        support
          .withScope({ signal, sessionId: request.sessionId })
          .collectPromptSections(request),
      model: {
        async *stream(request) {
          step++;
          const guidance = request.messages
            .filter((message) => message.role === "system")
            .map((message) => message.content)
            .join("\n");
          if (step === 1) {
            expect(guidance).not.toContain("custom-alias");
            yield {
              type: "tool-call",
              id: "install",
              name: "fixture_install",
              input: {},
            };
          } else if (step === 2) {
            expect(request.tools.map((tool) => tool.id)).toContain(
              "skill_execute",
            );
            expect(guidance).toContain("custom-alias");
            expect(guidance).toContain("custom-target");
            expect(guidance).not.toContain("Invoke skill_execute with");
            yield {
              type: "tool-call",
              id: "alias",
              name: "skill_execute",
              input: { skill: "custom-alias" },
            };
          } else if (step === 3) {
            const result = request.messages
              .filter((m) => m.role === "tool")
              .at(-1)!.content;
            expect(result).toMatch(/^<command-message>/);
            expect(result).toContain("Invoke skill_execute with custom-target");
            yield {
              type: "tool-call",
              id: "target",
              name: "skill_execute",
              input: { skill: "custom-target" },
            };
          } else {
            expect(
              request.messages.filter((m) => m.role === "tool").at(-1)!.content,
            ).toContain("Perform the requested task");
            yield { type: "text-delta", text: "Task completed" };
          }
          yield { type: "completed" };
        },
      },
    });
    for await (const _ of agent.run({
      sessionId: "s" as SessionId,
      runId: "r" as RunId,
      signal: new AbortController().signal,
      tools: [],
      messages: [
        {
          id: "m",
          role: "user",
          content: "Install and use the custom capability",
          createdAt: "now",
        },
      ],
    })) {
      /* consume */
    }
    expect(step).toBe(4);
  } finally {
    await executor?.close();
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});
