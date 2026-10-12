import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { ToolExecutor, ToolRegistry } from "@modera/agent-host";
import { PluginService } from "../apps/desktop/src/main/plugins/plugin-service";
import { AgentLoop } from "./fixtures/default-agent";
import type { SessionId, RunId } from "@modera/contracts";

it("discovers a CLI install before the next model snapshot and supports instruction-driven forwarding", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-skill-cli-loop-"));
  const registry = new ToolRegistry();
  const directory = join(root, ".agents", "skills");
  const service = new PluginService(
    join(root, "prefs.json"),
    join(root, "storage"),
    registry,
    [],
    { skillDirectories: [directory] },
  );
  try {
    await service.initialize();
    registry.register("fixture", {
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
    });
    let step = 0;
    const agent = new AgentLoop({
      executor: new ToolExecutor(registry, async () => true),
      collectPromptSections: (request) =>
        service.collectPromptSections(request),
      model: {
        async *stream(request) {
          step++;
          const skills = request.tools.find((t) => t.id === "skill_execute");
          if (step === 1) {
            expect(skills).toBeUndefined();
            yield {
              type: "tool-call",
              id: "install",
              name: "fixture_install",
              input: {},
            };
          } else if (step === 2) {
            expect(skills?.description).toContain("custom-alias");
            expect(skills?.description).toContain("custom-target");
            expect(skills?.description).not.toContain(
              "Invoke skill_execute with",
            );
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
    await service.close();
    await rm(root, { recursive: true, force: true });
  }
});
